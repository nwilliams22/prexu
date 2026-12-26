/**
 * Edit an item's Plex metadata: fields, tags, locks, artwork and per-item
 * settings. Nothing reaches the server until Save Changes.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAuth } from "../hooks/useAuth";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useToast } from "../hooks/useToast";
import { logger } from "../services/logger";
import { getItemMetadata } from "../services/plex-library";
import {
  applyArtwork,
  artworkLockName,
  buildEditParams,
  fieldsFor,
  getEditableItem,
  invalidateAfterMetadataEdit,
  metadataEditErrorMessage,
  saveItemSettings,
  saveMetadataEdits,
  tagsFor,
} from "../services/plex-metadata-edit";
import type {
  ArtworkChoice,
  ArtworkKind,
  EditableItem,
  FieldDef,
  MetadataDraft,
} from "../services/plex-metadata-edit";
import type { PlexMediaItem } from "../types/library";
import { describeStream, formatFileSize, matchInfoOf, versionHeading } from "./FileInfoDialog";
import ArtworkPicker from "./edit-metadata/ArtworkPicker";
import LockButton from "./edit-metadata/LockButton";
import TagEditor from "./edit-metadata/TagEditor";
import { editStyles as styles } from "./edit-metadata/styles";

const ARTWORK_TABS: Record<ArtworkKind, string> = {
  poster: "Poster",
  background: "Background",
  logo: "Logo",
  squareArt: "Square Art",
};
const ARTWORK_KINDS = Object.keys(ARTWORK_TABS) as ArtworkKind[];

type Tab = "general" | "tags" | "labels" | ArtworkKind | "info" | "advanced";
type ArtworkChoices = Partial<Record<ArtworkKind, ArtworkChoice>>;

interface EditMetadataDialogProps {
  ratingKey: string;
  /** Shown in the heading. */
  title: string;
  onClose: () => void;
  /** Called after a save, with the item as Plex now returns it if it could be read. */
  onSaved?: (item: PlexMediaItem | null) => void;
}

function fieldError(def: FieldDef, value: string): string | null {
  if (def.required && !value.trim()) return `${def.label} cannot be empty.`;
  if (def.kind === "date" && value !== "") {
    // Round-trip through Date so 2026-02-30 is caught as well.
    const date = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
      return `${def.label} must be a date like 2026-12-31.`;
    }
  }
  if (def.kind === "rating" && value !== "") {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 10) return `${def.label} must be between 0 and 10.`;
  }
  return null;
}

export default function EditMetadataDialog({ ratingKey, title, onClose, onSaved }: EditMetadataDialogProps) {
  const { server } = useAuth();
  const { toast } = useToast();
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, true);

  const [original, setOriginal] = useState<EditableItem | null>(null);
  const [draft, setDraft] = useState<MetadataDraft | null>(null);
  const [artwork, setArtwork] = useState<ArtworkChoices>({});
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [tab, setTab] = useState<Tab>("general");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const uri = server?.uri ?? "";
  const token = server?.accessToken ?? "";

  useEffect(() => {
    if (!uri) return;
    const controller = new AbortController();
    getEditableItem(uri, token, ratingKey, controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) return;
        setOriginal(loaded);
        setDraft({ fields: loaded.fields, tags: loaded.tags, locked: loaded.locked });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        logger.warn("metadata-edit", "load failed", { ratingKey, error: String(err) });
        setLoadError("Could not load this item's metadata from Plex.");
      });
    return () => controller.abort();
  }, [uri, token, ratingKey]);

  const edits = original && draft ? buildEditParams(original, draft) : null;
  const dirty = !!edits && ([...edits.keys()].length > 0
    || Object.keys(artwork).length > 0 || Object.keys(settings).length > 0);
  const invalid = original && draft
    ? fieldsFor(original.type)
        // A bad value Plex already had must not block unrelated edits.
        .filter((f) => draft.fields[f.name] !== original.fields[f.name])
        .map((f) => fieldError(f, draft.fields[f.name] ?? "")).find(Boolean) ?? null
    : null;

  const close = useCallback(() => { if (!saving) onClose(); }, [saving, onClose]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  /** Change the draft. An edited value is locked, as Plex's own editor does. */
  const edit = (name: string, change: (d: MetadataDraft) => MetadataDraft) =>
    setDraft((d) => d && { ...change(d), locked: new Set(d.locked).add(name) });
  const toggleLock = (name: string) => setDraft((d) => {
    if (!d) return d;
    const locked = new Set(d.locked);
    if (!locked.delete(name)) locked.add(name);
    return { ...d, locked };
  });

  const chooseArtwork = (kind: ArtworkKind, choice: ArtworkChoice | undefined) => {
    setArtwork(({ [kind]: _previous, ...rest }) => (choice ? { ...rest, [kind]: choice } : rest));
    if (choice) edit(artworkLockName(kind), (d) => d);
  };

  const save = async () => {
    if (!original || !draft || !edits || saving || invalid) return;
    setSaving(true);
    setSaveError(null);
    try {
      // Each step is cleared once Plex accepts it, so a retry after a
      // failure sends only what is still outstanding.
      for (const kind of ARTWORK_KINDS) {
        const choice = artwork[kind];
        if (!choice) continue;
        await applyArtwork(uri, token, ratingKey, kind, choice);
        setArtwork(({ [kind]: _done, ...rest }) => rest);
      }
      if ([...edits.keys()].length > 0) {
        await saveMetadataEdits(uri, token, original, edits);
        setOriginal({ ...original, ...draft });
      }
      if (Object.keys(settings).length > 0) await saveItemSettings(uri, token, ratingKey, settings);
    } catch (err) {
      logger.warn("metadata-edit", "save failed", { ratingKey, error: String(err) });
      setSaveError(metadataEditErrorMessage(err));
      setSaving(false);
      invalidateAfterMetadataEdit(); // an earlier step may have been applied
      return;
    }
    invalidateAfterMetadataEdit();
    const updated = await getItemMetadata<PlexMediaItem>(uri, token, ratingKey).catch(() => null);
    toast("Changes saved", "success");
    onSaved?.(updated);
    onClose();
  };

  const tabs: [Tab, string][] = [
    ["general", "General"],
    ["tags", "Tags"],
    ["labels", "Labels"],
    ...ARTWORK_KINDS.map((k): [Tab, string] => [k, ARTWORK_TABS[k]]),
    ["info", "Info"],
    ...(original?.settings.length ? [["advanced", "Advanced"] as [Tab, string]] : []),
  ];

  const renderField = (def: FieldDef) => {
    if (!draft || !original) return null;
    const id = `edit-${def.name}`;
    const value = draft.fields[def.name] ?? "";
    const props = {
      id,
      value,
      // Not type="date": WebKit shows an empty one as today's date.
      placeholder: def.kind === "date" ? "YYYY-MM-DD" : def.name === "titleSort" ? draft.fields.title : undefined,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const next = e.target.value;
        edit(def.name, (d) => ({ ...d, fields: { ...d.fields, [def.name]: next } }));
      },
    };
    return (
      <div key={def.name} style={styles.field}>
        <label htmlFor={id} style={styles.label}>{def.label}</label>
        <div style={styles.row}>
          <LockButton label={def.label} locked={draft.locked.has(def.name)} onToggle={() => toggleLock(def.name)} />
          {def.kind === "multiline" ? (
            <textarea {...props} rows={6} style={{ ...styles.input, resize: "vertical" }} />
          ) : (
            <input
              {...props}
              type={def.kind === "rating" ? "number" : "text"}
              {...(def.kind === "rating" ? { min: 0, max: 10, step: 0.1 } : {})}
              style={styles.input}
            />
          )}
        </div>
      </div>
    );
  };

  const renderTab = () => {
    if (loadError) return <p role="alert" style={styles.error}>{loadError}</p>;
    if (!original || !draft) return <p style={styles.hint}>Loading metadata...</p>;
    switch (tab) {
      case "general":
        return fieldsFor(original.type).map(renderField);
      case "tags":
      case "labels":
        return tagsFor(original.type).filter((t) => t.tab === tab).map((t) => (
          <TagEditor
            key={t.name}
            label={t.label}
            tags={draft.tags[t.name] ?? []}
            locked={draft.locked.has(t.name)}
            onChange={(next) => edit(t.name, (d) => ({ ...d, tags: { ...d.tags, [t.name]: next } }))}
            onToggleLock={() => toggleLock(t.name)}
          />
        ));
      case "info": {
        const match = matchInfoOf(original.item);
        const media = original.item.Media ?? [];
        return (
          <>
            <div style={styles.field}>
              <span style={styles.label}>Matched to</span>
              <p style={styles.info}>{match.label}</p>
              {[match.guid, ...match.externalIds].filter(Boolean).map((g) => (
                <p key={g} style={styles.hint}>{g}</p>
              ))}
            </div>
            {media.map((m, i) => (
              <div key={m.id} style={styles.field}>
                <span style={styles.label}>{versionHeading(m, i, media.length)}</span>
                {m.Part?.map((p) => (
                  <div key={p.id}>
                    <p style={styles.info}>{p.file}</p>
                    <p style={styles.hint}>
                      {[formatFileSize(p.size), ...(p.Stream ?? []).filter((s) => s.streamType !== 3).map(describeStream)]
                        .filter(Boolean).join(" / ")}
                    </p>
                  </div>
                ))}
              </div>
            ))}
          </>
        );
      }
      case "advanced":
        return original.settings.map((s) => (
          <div key={s.id} style={styles.field}>
            <label htmlFor={`setting-${s.id}`} style={styles.label}>{s.label}</label>
            <select
              id={`setting-${s.id}`}
              value={settings[s.id] ?? s.value}
              onChange={(e) => {
                const value = e.target.value;
                setSettings(({ [s.id]: _previous, ...rest }) => (value === s.value ? rest : { ...rest, [s.id]: value }));
              }}
              style={styles.input}
            >
              {!s.options.some((o) => o.value === s.value) && <option value={s.value}>{s.value || "Default"}</option>}
              {s.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {s.summary && <p style={styles.hint}>{s.summary}</p>}
          </div>
        ));
      default:
        return (
          <ArtworkPicker
            key={tab}
            serverUri={uri}
            serverToken={token}
            ratingKey={ratingKey}
            kind={tab}
            label={ARTWORK_TABS[tab]}
            wide={original.type === "episode"}
            choice={artwork[tab]}
            locked={draft.locked.has(artworkLockName(tab))}
            onChoose={(choice) => chooseArtwork(tab, choice)}
            onToggleLock={() => toggleLock(artworkLockName(tab))}
          />
        );
    }
  };

  const canSave = dirty && !saving && !invalid;
  const problem = invalid ?? saveError;

  return createPortal(
    // A stray click outside must not throw away typed changes.
    <div style={styles.backdrop} onClick={() => { if (!dirty) close(); }}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Edit ${title}`}
        style={styles.panel}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={styles.header}>
          <h2 style={styles.title}>Edit {title}</h2>
        </div>
        <div style={styles.body}>
          <div role="tablist" aria-label="Metadata sections" aria-orientation="vertical" style={styles.tabs}>
            {tabs.map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                id={`edit-tab-${key}`}
                aria-selected={tab === key}
                aria-controls="edit-tabpanel"
                onClick={() => setTab(key)}
                style={{ ...styles.tab, ...(tab === key ? styles.tabActive : {}) }}
              >
                {label}
              </button>
            ))}
          </div>
          <div
            role="tabpanel"
            id="edit-tabpanel"
            aria-labelledby={`edit-tab-${tab}`}
            inert={saving}
            style={styles.content}
          >
            {renderTab()}
          </div>
        </div>
        <div style={styles.footer}>
          {problem && <p role="alert" style={{ ...styles.error, marginRight: "auto" }}>{problem}</p>}
          <button type="button" onClick={close} disabled={saving} style={styles.secondaryButton}>Cancel</button>
          <button
            type="button"
            onClick={save}
            disabled={!canSave}
            style={{ ...styles.primaryButton, ...(canSave ? {} : { opacity: 0.5, cursor: "not-allowed" }) }}
          >
            {saving ? "Saving..." : "Save Changes"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
