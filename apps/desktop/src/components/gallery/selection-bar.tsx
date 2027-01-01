"use client";

import { TrashIcon } from "@/components/gallery/gallery-icons";
import { CheckIcon, DownloadIcon, StackIcon, StarIcon } from "@/components/icons";
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupText } from "@/components/liquid-glass/glass-button-group";
import { useClearTint, useGlass } from "@/components/look-provider";
import { Button } from "@/components/ui/button";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";

export interface SelectionBarProps {
  count: number;
  bytes: number;
  /** Why the selection can't be downloaded as one file. */
  zipProblem: string | null;
  onSelectAll: () => void;
  onClear: () => void;
  onFavorite: () => void;
  onAddToAlbum: () => void;
  /** Only in New. */
  onMarkSeen?: () => void;
  /** Every selected post is seen already. */
  allSeen?: boolean;
  /** Only in one of the user's albums. */
  onRemoveFromAlbum?: () => void;
  onDownload: () => void;
  onDelete: () => void;
  onDone: () => void;
}

/** What can be done with the selected files. It floats over the bottom of the grid. */
export function SelectionBar(props: SelectionBarProps) {
  const { count, bytes, zipProblem, onSelectAll, onClear, onFavorite, onAddToAlbum, onMarkSeen, allSeen, onRemoveFromAlbum, onDownload, onDelete, onDone } = props;
  const glass = useGlass();
  const tint = useClearTint();
  const none = count === 0;
  const summary = none ? "Nothing selected" : `${formatCount(count)} ${count === 1 ? "file" : "files"} selected · ${formatBytes(bytes)}`;
  const problem = zipProblem ? (
    <p role="alert" className="m-0 w-full text-center text-small text-danger">
      {zipProblem}
    </p>
  ) : null;

  if (glass) {
    return (
      <div data-selection className="sticky bottom-4 z-20 flex flex-col items-center gap-2">
        <GlassButtonGroup aria-label="Selection" className="max-w-full flex-wrap justify-center">
          <GlassButtonGroup material="clear" tint={tint}>
            <GlassButtonGroupText className="font-semibold tabular-nums !opacity-100" aria-live="polite">
              {summary}
            </GlassButtonGroupText>
            <GlassButtonGroupItem onClick={onSelectAll}>Select all</GlassButtonGroupItem>
            <GlassButtonGroupItem disabled={none} onClick={onClear}>
              Clear
            </GlassButtonGroupItem>
          </GlassButtonGroup>
          <GlassButtonGroup material="clear" tint={tint}>
            <GlassButtonGroupItem aria-label="Favorite" title="Favorite" disabled={none} onClick={onFavorite}>
              <StarIcon />
              <span className="max-lg:sr-only">Favorite</span>
            </GlassButtonGroupItem>
            <GlassButtonGroupItem aria-label="Add to album" title="Add to album" disabled={none} onClick={onAddToAlbum}>
              <StackIcon />
              <span className="max-lg:sr-only">Add to album</span>
            </GlassButtonGroupItem>
            {onMarkSeen ? (
              <GlassButtonGroupItem aria-label="Mark as seen" title="Mark as seen" disabled={none || allSeen} onClick={onMarkSeen}>
                <CheckIcon />
                <span className="max-lg:sr-only">Mark as seen</span>
              </GlassButtonGroupItem>
            ) : null}
            {onRemoveFromAlbum ? (
              <GlassButtonGroupItem disabled={none} onClick={onRemoveFromAlbum}>
                Remove from album
              </GlassButtonGroupItem>
            ) : null}
            <GlassButtonGroupItem aria-label="Download" title={zipProblem ?? "Download"} disabled={none || zipProblem !== null} onClick={onDownload}>
              <DownloadIcon />
              <span className="max-lg:sr-only">Download</span>
            </GlassButtonGroupItem>
          </GlassButtonGroup>
          {/* What removes stands apart from what doesn't, on solid ground: red is lost on glass over photos. */}
          <GlassButtonGroup className="bg-surface">
            <GlassButtonGroupItem aria-label="Delete" title="Delete" disabled={none} onClick={onDelete} className="text-danger">
              <TrashIcon />
              <span className="max-lg:sr-only">Delete</span>
            </GlassButtonGroupItem>
          </GlassButtonGroup>
          <GlassButtonGroup className="bg-primary text-on-primary">
            <GlassButtonGroupItem onClick={onDone}>Done</GlassButtonGroupItem>
          </GlassButtonGroup>
        </GlassButtonGroup>
        {problem}
      </div>
    );
  }

  return (
    <div
      role="toolbar"
      aria-label="Selection"
      className="sticky bottom-4 z-20 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-line-strong bg-surface py-2 pr-2 pl-4"
    >
      <span className="text-label font-semibold tabular-nums" aria-live="polite">
        {summary}
      </span>
      <div className="flex gap-1">
        <Button variant="ghost" size="sm" onClick={onSelectAll}>
          Select all
        </Button>
        <Button variant="ghost" size="sm" disabled={none} onClick={onClear}>
          Clear
        </Button>
      </div>
      <div className="ml-auto flex flex-wrap gap-1">
        <Button size="sm" disabled={none} onClick={onFavorite}>
          <StarIcon />
          Favorite
        </Button>
        <Button size="sm" disabled={none} onClick={onAddToAlbum}>
          <StackIcon />
          Add to album
        </Button>
        {onMarkSeen ? (
          <Button size="sm" disabled={none || allSeen} onClick={onMarkSeen}>
            <CheckIcon />
            Mark as seen
          </Button>
        ) : null}
        {onRemoveFromAlbum ? (
          <Button size="sm" disabled={none} onClick={onRemoveFromAlbum}>
            Remove from album
          </Button>
        ) : null}
        <Button size="sm" disabled={none || zipProblem !== null} title={zipProblem ?? undefined} onClick={onDownload}>
          <DownloadIcon />
          Download
        </Button>
        <Button variant="danger" size="sm" disabled={none} onClick={onDelete}>
          <TrashIcon />
          Delete
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone}>
          Done
        </Button>
      </div>
      {problem}
    </div>
  );
}
