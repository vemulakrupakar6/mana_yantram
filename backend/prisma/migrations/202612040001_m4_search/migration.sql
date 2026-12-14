-- Milestone 4 · P1 (search): AREAS-mode coverage is matched by the plot's village or mandal.
CREATE INDEX "provider_coverage_areas_village_id_idx" ON "provider_coverage_areas" ("village_id");
CREATE INDEX "provider_coverage_areas_mandal_id_idx" ON "provider_coverage_areas" ("mandal_id");
