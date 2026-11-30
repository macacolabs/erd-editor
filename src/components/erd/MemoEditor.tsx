"use client";
// Memo editor modal. Textarea is uncontrolled and commits on blur.
import { useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { useErdStore } from "./store";
import { useT } from "./i18n";
import { MEMO_COLORS } from "./doc";
import { EditorModal } from "./EditorModal";
import { confirmDeleteMemo } from "./actions";

export function MemoEditor() {
  const t = useT();
  const { memos, selectedMemoId, closeEditor, updateMemo } = useErdStore(
    useShallow((s) => ({
      memos: s.memos,
      selectedMemoId: s.selectedMemoId,
      closeEditor: s.closeEditor,
      updateMemo: s.updateMemo,
    })),
  );
  const memo = memos.find((m) => m.id === selectedMemoId);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const focused = useRef(false);
  const memoId = memo?.id;
  const text = memo?.text;

  useEffect(() => {
    if (ref.current) ref.current.value = text ?? "";
    // Reset only when switching memos (matches source deps).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memoId]);
  useEffect(() => {
    const el = ref.current;
    if (el && !focused.current && el.value !== (text ?? "")) el.value = text ?? "";
  }, [text]);

  if (!memo) return null;

  return (
    <EditorModal
      title="Memo"
      icon="sticky_note_2"
      onClose={closeEditor}
      testId="memo-edit-panel"
      headerActions={
        <button
          className="text-on-surface-variant hover:text-error transition-colors flex items-center cursor-pointer"
          onClick={() => {
            void confirmDeleteMemo(memo.id);
          }}
          title={t("common.delete")}
          data-testid="memo-editor-delete"
        >
          <span className="material-symbols-outlined text-[18px]">delete</span>
        </button>
      }
    >
      <div className="p-4 flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant opacity-70">
            {t("memo.content")}
          </label>
          <textarea
            ref={ref}
            defaultValue={memo.text}
            className="w-full bg-surface-container rounded-lg border border-outline-variant px-3 py-2 text-sm text-on-surface resize-none outline-none focus:border-primary transition-colors"
            style={{ minHeight: 160 }}
            onFocus={() => {
              focused.current = true;
            }}
            onBlur={(e) => {
              focused.current = false;
              updateMemo(memo.id, { text: e.target.value });
            }}
            placeholder={t("memo.contentPlaceholder")}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant opacity-70">
            {t("memo.color")}
          </label>
          <div className="flex gap-2 flex-wrap">
            {MEMO_COLORS.map((c) => (
              <button
                key={c}
                className="w-8 h-8 rounded-lg cursor-pointer transition-transform hover:scale-110"
                style={{
                  background: c,
                  border: memo.color === c ? "2.5px solid #6366f1" : "2px solid transparent",
                  boxShadow: memo.color === c ? "0 0 0 1px #6366f1" : "none",
                }}
                onClick={() => updateMemo(memo.id, { color: c })}
                title={t("memo.changeColor")}
              />
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant opacity-70">
            {t("memo.size")}
          </label>
          <p className="text-xs text-outline m-0">
            {Math.round(memo.width)} × {Math.round(memo.height)} px
            <span className="ml-2 text-on-surface-variant">{t("memo.sizeHint")}</span>
          </p>
        </div>
      </div>
    </EditorModal>
  );
}
