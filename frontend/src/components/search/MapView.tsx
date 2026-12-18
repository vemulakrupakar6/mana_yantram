import { useEffect, useRef, useState } from "react";
import maplibregl, { type GeoJSONSource, type Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { FeatureCollection, Point, Polygon } from "geojson";
import type { MapFeature } from "@/api/search.api";

/**
 * MapLibre GL map (OpenFreeMap tiles by default). This module is only ever imported lazily, so
 * MapLibre lands in its own chunk and is downloaded only when someone opens a map.
 *
 * Text from the API (provider names) is never written as HTML: popups are built with textContent.
 */
const STYLE_URL =
  (import.meta.env.VITE_MAP_STYLE_URL as string | undefined) ||
  "https://tiles.openfreemap.org/styles/liberty";
const GREEN = "#1f7a3a";

export function hasWebGL() {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

export interface MapViewProps {
  /** Accessible name of the map region. */
  label: string;
  /** Shown instead of the map when WebGL is missing or the style cannot load. */
  fallback: string;
  center: { lat: number; lng: number };
  /** The farmer's plot, drawn as a marker. */
  plot?: { lat: number; lng: number; label: string };
  features?: MapFeature[];
  /** A coverage polygon (e.g. the provider's radius) to outline. */
  area?: Polygon | null;
  /** Builds the popup for a provider point (plain DOM, no HTML strings). */
  popup?: (properties: MapFeature["properties"]) => HTMLElement;
}

export default function MapView({
  label,
  fallback,
  center,
  plot,
  features,
  area,
  popup,
}: MapViewProps) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const loaded = useRef(false);
  const latest = useRef({ features, area, popup });
  const [failed, setFailed] = useState(() => !hasWebGL());

  useEffect(() => {
    latest.current = { features, area, popup };
  });

  useEffect(() => {
    if (failed || !container.current) return;
    const instance = new maplibregl.Map({
      container: container.current,
      style: STYLE_URL,
      center: [center.lng, center.lat],
      zoom: 10,
      attributionControl: { compact: false },
      cooperativeGestures: true,
    });
    map.current = instance;
    instance.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    instance.on("error", () => {
      if (!loaded.current) setFailed(true);
    });
    if (plot) {
      const marker = document.createElement("div");
      marker.className = "map-plot-marker";
      marker.setAttribute("role", "img");
      marker.setAttribute("aria-label", plot.label);
      new maplibregl.Marker({ element: marker }).setLngLat([plot.lng, plot.lat]).addTo(instance);
    }
    instance.on("load", () => {
      loaded.current = true;
      instance.addSource("coverage", { type: "geojson", data: emptyCollection() });
      instance.addLayer({
        id: "coverage-fill",
        type: "fill",
        source: "coverage",
        paint: { "fill-color": GREEN, "fill-opacity": 0.08 },
      });
      instance.addLayer({
        id: "coverage-line",
        type: "line",
        source: "coverage",
        paint: { "line-color": GREEN, "line-width": 2 },
      });
      instance.addSource("providers", {
        type: "geojson",
        data: emptyCollection(),
        cluster: true,
        clusterRadius: 45,
        clusterMaxZoom: 13,
      });
      instance.addLayer({
        id: "clusters",
        type: "circle",
        source: "providers",
        filter: ["has", "point_count"],
        paint: {
          "circle-color": GREEN,
          "circle-opacity": 0.85,
          "circle-radius": ["step", ["get", "point_count"], 16, 10, 22, 50, 28],
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      });
      instance.addLayer({
        id: "cluster-count",
        type: "symbol",
        source: "providers",
        filter: ["has", "point_count"],
        layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 13 },
        paint: { "text-color": "#ffffff" },
      });
      instance.addLayer({
        id: "provider-point",
        type: "circle",
        source: "providers",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-color": GREEN,
          "circle-radius": 9,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      });
      instance.on("click", "clusters", async (event) => {
        const feature = event.features?.[0];
        const id = feature?.properties?.cluster_id as number | undefined;
        if (!feature || id === undefined) return;
        const zoom = await (
          instance.getSource("providers") as GeoJSONSource
        ).getClusterExpansionZoom(id);
        instance.easeTo({
          center: (feature.geometry as Point).coordinates as [number, number],
          zoom,
        });
      });
      instance.on("click", "provider-point", (event) => {
        const feature = event.features?.[0];
        const build = latest.current.popup;
        if (!feature || !build) return;
        new maplibregl.Popup({ offset: 12, maxWidth: "260px" })
          .setLngLat((feature.geometry as Point).coordinates as [number, number])
          .setDOMContent(build(feature.properties as MapFeature["properties"]))
          .addTo(instance);
      });
      for (const layer of ["clusters", "provider-point"]) {
        instance.on("mouseenter", layer, () => (instance.getCanvas().style.cursor = "pointer"));
        instance.on("mouseleave", layer, () => (instance.getCanvas().style.cursor = ""));
      }
      draw(instance, latest.current.features, latest.current.area, plot);
    });
    return () => {
      loaded.current = false;
      map.current = null;
      instance.remove();
    };
    // The map is created once; data changes are pushed by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [failed]);

  useEffect(() => {
    if (map.current && loaded.current) draw(map.current, features, area, plot);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [features, area]);

  if (failed)
    return (
      <p className="map-fallback" role="status">
        {fallback}
      </p>
    );
  return <div ref={container} className="map-view" role="region" aria-label={label} />;
}

function emptyCollection(): FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

/** Pushes the data into the sources and frames the plot, the points and the coverage. */
function draw(
  instance: MapLibreMap,
  features: MapFeature[] | undefined,
  area: Polygon | null | undefined,
  plot: MapViewProps["plot"],
) {
  (instance.getSource("providers") as GeoJSONSource | undefined)?.setData({
    type: "FeatureCollection",
    features: features ?? [],
  });
  (instance.getSource("coverage") as GeoJSONSource | undefined)?.setData(
    area
      ? {
          type: "FeatureCollection",
          features: [{ type: "Feature", geometry: area, properties: {} }],
        }
      : emptyCollection(),
  );
  const bounds = new maplibregl.LngLatBounds();
  for (const f of features ?? []) bounds.extend(f.geometry.coordinates);
  for (const ring of area?.coordinates ?? [])
    for (const point of ring) bounds.extend(point as [number, number]);
  if (plot) bounds.extend([plot.lng, plot.lat]);
  if (!bounds.isEmpty()) instance.fitBounds(bounds, { padding: 48, maxZoom: 13, duration: 0 });
}
