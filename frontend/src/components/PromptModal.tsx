import { useEffect, useRef, useState } from "react";
import type { PromptDialogState } from "../types";

interface PromptModalProps {
  dialog: PromptDialogState | null;
  onClose: () => void;
  onSubmitNewFile: (parentDir: string, name: string) => void;
  onSubmitNewFolder: (parentDir: string, name: string) => void;
  onSubmitRename: (targetPath: string, newName: string) => void;
  onConfirmDelete: (targetPath: string) => void;
}

export function PromptModal({
  dialog,
  onClose,
  onSubmitNewFile,
  onSubmitNewFolder,
  onSubmitRename,
  onConfirmDelete,
}: PromptModalProps) {
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!dialog) return;
    if (dialog.kind === "rename") {
      setValue(dialog.currentName);
    } else {
      setValue("");
    }
    setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
  }, [dialog]);

  if (!dialog) return null;

  const isDelete = dialog.kind === "delete";
  const title =
    dialog.kind === "new-file"
      ? "New File"
      : dialog.kind === "new-folder"
        ? "New Folder"
        : dialog.kind === "rename"
          ? "Rename"
          : `Delete ${dialog.isDir ? "Folder" : "File"}`;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (dialog.kind === "delete") {
      onConfirmDelete(dialog.targetPath);
      onClose();
      return;
    }
    const trimmed = value.trim();
    if (!trimmed) return;
    if (dialog.kind === "new-file") {
      onSubmitNewFile(dialog.parentDir, trimmed);
    } else if (dialog.kind === "new-folder") {
      onSubmitNewFolder(dialog.parentDir, trimmed);
    } else if (dialog.kind === "rename") {
      onSubmitRename(dialog.targetPath, trimmed);
    }
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-xl bg-[var(--bg-panel)] border border-[var(--border-strong)] shadow-2xl p-5 space-y-4"
      >
        <div className="text-[15px] font-semibold text-[var(--text-heading)]">{title}</div>

        {isDelete ? (
          <div className="space-y-1.5 text-[13.5px] text-[var(--text-secondary)]">
            <p>
              Permanently delete <span className="font-mono text-[var(--text-heading)]">{dialog.name}</span>
              {dialog.isDir ? " and all of its contents" : ""}?
            </p>
            <p className="font-mono text-xs text-[var(--text-muted)] break-all">{dialog.targetPath}</p>
          </div>
        ) : (
          <input
            ref={inputRef}
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
            }}
            placeholder={dialog.kind === "new-file" ? "example.ts" : "folder-name"}
            className="w-full px-3 py-2 rounded bg-[var(--bg-base)] border border-[var(--border-strong)] text-[14px] text-[var(--text-heading)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
          />
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            className={`px-3.5 py-1.5 rounded text-[13px] font-medium text-white cursor-pointer ${
              isDelete
                ? "bg-[#dc2626] hover:bg-[#ef4444]"
                : "bg-[var(--accent)] hover:brightness-110"
            }`}
          >
            {isDelete ? "Delete" : "Confirm"}
          </button>
        </div>
      </form>
    </div>
  );
}
