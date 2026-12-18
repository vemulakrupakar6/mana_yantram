import { Tractor } from "lucide-react";
import { useFileObjectUrl } from "@/hooks/useFileObjectUrl";

/** A protected equipment photo (fetched with the session), or a placeholder icon. */
export function ServicePhoto({
  url,
  alt,
  className,
}: {
  url: string | null;
  alt: string;
  className?: string;
}) {
  const photo = useFileObjectUrl(url);
  return (
    <div className={"service-photo " + (className ?? "")}>
      {photo.src ? (
        <img src={photo.src} alt={alt} loading="lazy" />
      ) : (
        <Tractor aria-hidden="true" size={30} />
      )}
    </div>
  );
}
