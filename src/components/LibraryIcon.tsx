import { Camera, Film, Folder, Music, Tv } from "lucide-react";
import type { LibraryType } from "../types/library";

interface LibraryIconProps {
  type: LibraryType;
  size?: number;
  color?: string;
}

/** Library-type glyph from the Lucide set (2 px stroke, Cinema icon rule). */
function LibraryIcon({
  type,
  size = 20,
  color = "currentColor",
}: LibraryIconProps) {
  const Icon =
    type === "movie"
      ? Film
      : type === "show"
        ? Tv
        : type === "artist"
          ? Music
          : type === "photo"
            ? Camera
            : Folder;
  return (
    <Icon
      size={size}
      color={color}
      strokeWidth={2}
      aria-hidden="true"
      data-library-icon={type}
    />
  );
}

export default LibraryIcon;
