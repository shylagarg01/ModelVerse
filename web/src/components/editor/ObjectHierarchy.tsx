import { useState } from "react";
import {
  Box,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Folder,
  Lock,
  Pencil,
  Trash2,
  Unlock,
} from "lucide-react";
import type { HierarchyNode } from "./engine/types";

interface ObjectHierarchyProps {
  nodes: HierarchyNode[];
  selectedIds: string[];
  onSelect: (uuid: string, multi?: boolean) => void;
  onSelectAll: () => void;
  onToggleVisibility: (uuid: string) => void;
  onToggleLock: (uuid: string) => void;
  onRename: (uuid: string, newName: string) => void;
  onDuplicate: (uuid: string) => void;
  onDelete: (uuid: string) => void;
}

export function ObjectHierarchy({
  nodes,
  selectedIds,
  onSelect,
  onSelectAll,
  onToggleVisibility,
  onToggleLock,
  onRename,
  onDuplicate,
  onDelete,
}: ObjectHierarchyProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [editingUuid, setEditingUuid] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");

  const toggleExpand = (uuid: string) => {
    setExpanded((prev) => ({ ...prev, [uuid]: prev[uuid] === false }));
  };

  const startRename = (node: HierarchyNode) => {
    setEditingUuid(node.uuid);
    setDraftName(node.name);
  };

  const commitRename = (uuid: string) => {
    const trimmed = draftName.trim();
    if (trimmed) {
      onRename(uuid, trimmed);
    }
    setEditingUuid(null);
  };

  const renderNode = (node: HierarchyNode, depth: number) => {
    const isSelected = selectedIds.includes(node.uuid);
    const hasChildren = node.children.length > 0;
    const isExpanded = expanded[node.uuid] !== false;

    return (
      <div key={node.uuid}>
        <div
          className={`group flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs transition ${
            isSelected
              ? "bg-primary/15 text-foreground font-medium ring-1 ring-primary/40"
              : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          }`}
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={() => toggleExpand(node.uuid)}
              className="flex size-4 shrink-0 items-center justify-center rounded hover:bg-accent"
            >
              {isExpanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            </button>
          ) : (
            <span className="size-4 shrink-0" />
          )}

          {node.type === "Group" ? (
            <Folder className="size-3.5 shrink-0 text-primary" />
          ) : (
            <Box className="size-3.5 shrink-0 text-primary/80" />
          )}

          {editingUuid === node.uuid ? (
            <input
              type="text"
              value={draftName}
              autoFocus
              onChange={(e) => setDraftName(e.target.value)}
              onBlur={() => commitRename(node.uuid)}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitRename(node.uuid);
                if (e.key === "Escape") setEditingUuid(null);
              }}
              className="h-5 min-w-0 flex-1 rounded border border-primary bg-background px-1 text-xs text-foreground focus:outline-none"
            />
          ) : (
            <button
              type="button"
              onClick={(e) => onSelect(node.uuid, e.shiftKey)}
              onDoubleClick={() => startRename(node)}
              className="min-w-0 flex-1 truncate text-left"
              title={`${node.name} (${node.type}) — double-click to rename`}
            >
              {node.name}
            </button>
          )}

          <div className="flex shrink-0 items-center gap-0.5 opacity-70 group-hover:opacity-100">
            <button
              type="button"
              onClick={() => startRename(node)}
              title="Rename"
              className="hidden rounded p-0.5 hover:bg-accent group-hover:inline-flex"
            >
              <Pencil className="size-3" />
            </button>
            <button
              type="button"
              onClick={() => onDuplicate(node.uuid)}
              title="Duplicate"
              className="hidden rounded p-0.5 hover:bg-accent group-hover:inline-flex"
            >
              <Copy className="size-3" />
            </button>
            <button
              type="button"
              onClick={() => onToggleLock(node.uuid)}
              title={node.locked ? "Unlock" : "Lock"}
              className={`rounded p-0.5 hover:bg-accent ${node.locked ? "text-amber-500" : ""}`}
            >
              {node.locked ? <Lock className="size-3" /> : <Unlock className="size-3" />}
            </button>
            <button
              type="button"
              onClick={() => onToggleVisibility(node.uuid)}
              title={node.visible ? "Hide" : "Show"}
              className="rounded p-0.5 hover:bg-accent"
            >
              {node.visible ? <Eye className="size-3" /> : <EyeOff className="size-3 text-muted-foreground/50" />}
            </button>
            <button
              type="button"
              onClick={() => onDelete(node.uuid)}
              title="Delete"
              className="hidden rounded p-0.5 hover:bg-destructive/15 hover:text-destructive group-hover:inline-flex"
            >
              <Trash2 className="size-3" />
            </button>
          </div>
        </div>

        {hasChildren && isExpanded && (
          <div>{node.children.map((child) => renderNode(child, depth + 1))}</div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Scene Hierarchy
        </span>
        <button
          type="button"
          onClick={onSelectAll}
          className="text-[11px] font-medium text-primary hover:underline"
        >
          Entire Model
        </button>
      </div>
      <div className="max-h-48 space-y-0.5 overflow-y-auto rounded-xl border border-border/70 bg-background/60 p-1.5">
        {nodes.length === 0 ? (
          <p className="py-3 text-center text-xs text-muted-foreground">No objects in scene</p>
        ) : (
          nodes.map((node) => renderNode(node, 0))
        )}
      </div>
    </div>
  );
}
