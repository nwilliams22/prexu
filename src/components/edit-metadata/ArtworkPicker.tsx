import { useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { getImageUrl } from "../../services/plex-library";
import { getArtworkOptions } from "../../services/plex-metadata-edit";
import type { ArtworkChoice, ArtworkKind, ArtworkOption } from "../../services/plex-metadata-edit";
import { logger } from "../../services/logger";
import LockButton from "./LockButton";
import { editStyles as styles } from "./styles";

/** Thumbnail size per kind; episode "posters" are 16:9 stills. */
const SIZE = {
  poster: { width: 130, height: 195 },
  still: { width: 230, height: 130 },
  background: { width: 230, height: 130 },
  logo: { width: 230, height: 110 },
  squareArt: { width: 150, height: 150 },
};

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

interface ArtworkPickerProps {
  serverUri: string;
  serverToken: string;
  ratingKey: string;
  kind: ArtworkKind;
  label: string;
  wide?: boolean;
  choice: ArtworkChoice | undefined;
  locked: boolean;
  onChoose: (choice: ArtworkChoice | undefined) => void;
  onToggleLock: () => void;
}

export default function ArtworkPicker({
  serverUri, serverToken, ratingKey, kind, label, wide, choice, locked, onChoose, onToggleLock,
}: ArtworkPickerProps) {
  const [options, setOptions] = useState<ArtworkOption[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [url, setUrl] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const size = kind === "poster" && wide ? SIZE.still : SIZE[kind];

  useEffect(() => {
    const controller = new AbortController();
    getArtworkOptions(serverUri, serverToken, ratingKey, kind, controller.signal)
      .then((found) => { if (!controller.signal.aborted) setOptions(found); })
      .catch((err) => {
        if (controller.signal.aborted) return;
        logger.warn("metadata-edit", "artwork list failed", { kind, error: String(err) });
        setFailed(true);
      });
    return () => controller.abort();
  }, [serverUri, serverToken, ratingKey, kind]);

  // The app's CSP allows data: images but not blob:, so read the file.
  const file = choice?.source === "file" ? choice.file : null;
  useEffect(() => {
    setFilePreview(null);
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setFilePreview(String(reader.result));
    reader.readAsDataURL(file);
    return () => { reader.onload = null; };
  }, [file]);

  const chooseFile = (picked: File | undefined) => {
    if (!picked) return;
    if (!picked.type.startsWith("image/")) return setInputError("Choose an image file.");
    if (picked.size > MAX_UPLOAD_BYTES) return setInputError("Choose an image smaller than 20 MB.");
    setInputError(null);
    onChoose({ source: "file", file: picked, name: picked.name });
  };

  const chooseUrl = () => {
    const value = url.trim();
    if (!/^https?:\/\/\S+$/i.test(value)) return setInputError("Enter a full image address starting with http:// or https://.");
    setInputError(null);
    onChoose({ source: "url", url: value });
    setUrl("");
  };

  const isSelected = (o: ArtworkOption) =>
    choice ? choice.source === "existing" && choice.id === o.id : o.selected;
  const newImage = choice?.source === "url" ? choice.url : choice?.source === "file" ? filePreview : null;
  const tile = { ...styles.artTile, width: size.width, height: size.height };
  const fit: React.CSSProperties = { ...styles.artImage, objectFit: kind === "logo" ? "contain" : "cover" };

  return (
    <>
      <div style={styles.row}>
        <LockButton label={label} locked={locked} onToggle={onToggleLock} />
        <button type="button" onClick={() => fileRef.current?.click()} style={styles.secondaryButton}>
          <Upload size={16} aria-hidden="true" /> Upload image
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          aria-label={`Upload ${label}`}
          hidden
          onChange={(e) => {
            chooseFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <input
          type="url"
          aria-label={`${label} image address`}
          placeholder="Or paste an image address"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            chooseUrl();
          }}
          style={styles.input}
        />
        <button type="button" onClick={chooseUrl} disabled={!url.trim()} style={{ ...styles.secondaryButton, opacity: url.trim() ? 1 : 0.5 }}>
          Use
        </button>
      </div>
      {inputError && <p role="alert" style={styles.error}>{inputError}</p>}
      {failed && <p role="alert" style={styles.error}>Could not load the available images. You can still add your own.</p>}
      {!options && !failed && <p style={styles.hint}>Loading images...</p>}
      {options?.length === 0 && !newImage && <p style={styles.hint}>Plex has no images for this. Add your own above.</p>}

      <div role="radiogroup" aria-label={label} style={styles.artGrid}>
        {choice && choice.source !== "existing" && (
          <button type="button" role="radio" aria-checked aria-label="New image" style={{ ...tile, ...styles.artSelected }}>
            {newImage && <img src={newImage} alt="" referrerPolicy="no-referrer" style={fit} />}
          </button>
        )}
        {options?.map((o, i) => {
          const selected = isSelected(o);
          return (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={`${label} ${i + 1}${o.selected ? " (current)" : ""}`}
              title={o.provider}
              onClick={() => onChoose(o.selected ? undefined : { source: "existing", id: o.id })}
              style={{ ...tile, ...(selected ? styles.artSelected : {}) }}
            >
              <img
                src={getImageUrl(serverUri, serverToken, o.image, size.width * 2, size.height * 2)}
                alt=""
                loading="lazy"
                decoding="async"
                style={fit}
              />
            </button>
          );
        })}
      </div>
    </>
  );
}
