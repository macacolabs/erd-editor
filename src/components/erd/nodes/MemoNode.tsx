"use client";
// Sticky-note node.
import { memo, useEffect, useRef } from "react";
import { NodeResizer, type NodeProps } from "@xyflow/react";
import { useErdStore } from "../store";
import { useT } from "../i18n";
import { MEMO_COLORS } from "../doc";
import type { MemoFlowNode } from "../flow-types";

function MemoNodeImpl({ data }: NodeProps<MemoFlowNode>) {
  const t = useT();
  const memoData = data;
  const updateMemo = useErdStore((s) => s.updateMemo);
  const deleteMemo = useErdStore((s) => s.deleteMemo);
  const selectMemo = useErdStore((s) => s.selectMemo);
  const selectedMemoId = useErdStore((s) => s.selectedMemoId);
  const selectedEntityIds = useErdStore((s) => s.selectedEntityIds);
  const selectedMemoIds = useErdStore((s) => s.selectedMemoIds);
  const updateMemoSize = useErdStore((s) => s.updateMemoSize);
  const selected = selectedMemoId === memoData.id;
  const inMulti = selectedMemoIds.includes(memoData.id) && selectedEntityIds.length + selectedMemoIds.length > 1;
  const textRef = useRef<HTMLTextAreaElement>(null);
  const focused = useRef(false);

  // sync external text changes (undo, editor modal) while not typing
  useEffect(() => {
    const el = textRef.current;
    if (el && !focused.current && el.value !== memoData.text) el.value = memoData.text;
  }, [memoData.text]);

  return (
    <div
      className="w-full h-full flex flex-col rounded-lg overflow-hidden shadow-lg group"
      style={{ background: memoData.color, minWidth: 120, minHeight: 80 }}
      data-testid="memo-node"
      data-memo-id={memoData.id}
      onClick={(e) => {
        e.stopPropagation();
        if (!inMulti) selectMemo(memoData.id);
      }}
    >
      <NodeResizer
        isVisible={selected}
        minWidth={120}
        minHeight={80}
        lineStyle={{ borderColor: "#6366f1", borderWidth: 1 }}
        handleStyle={{ borderColor: "#6366f1", background: "#fff", width: 8, height: 8, borderRadius: 2 }}
        onResizeEnd={(_, p) => updateMemoSize(memoData.id, p.width, p.height)}
      />
      <div
        className="shrink-0 flex items-center justify-between px-2"
        style={{ height: 24, background: "rgba(0,0,0,0.10)" }}
      >
        <span className="material-symbols-outlined text-[14px]" style={{ color: "#374151", fontSize: 14 }}>
          sticky_note_2
        </span>
        <div className="flex items-center gap-0.5">
          {MEMO_COLORS.map((c) => (
            <button
              key={c}
              className="nodrag w-3 h-3 rounded-full cursor-pointer opacity-0 group-hover:opacity-100 transition-opacity hover:scale-125"
              style={{
                background: c,
                border: memoData.color === c ? "1.5px solid #374151" : "1.5px solid rgba(55,65,81,0.3)",
              }}
              onClick={(e) => {
                e.stopPropagation();
                updateMemo(memoData.id, { color: c });
              }}
              title={t("memo.changeColor")}
            />
          ))}
          <button
            className={`nodrag material-symbols-outlined cursor-pointer transition-opacity ml-1 hover:!opacity-100 ${selected ? `opacity-70` : `opacity-0 group-hover:opacity-70`}`}
            style={{ color: "#374151", fontSize: 14 }}
            onClick={(e) => {
              e.stopPropagation();
              deleteMemo(memoData.id);
            }}
            title={t("delete.memo.title")}
          >
            close
          </button>
        </div>
      </div>
      <textarea
        ref={textRef}
        defaultValue={memoData.text}
        className="nodrag nopan flex-1 bg-transparent resize-none outline-none border-none p-2 text-[13px] leading-relaxed placeholder:text-gray-400"
        style={{ color: "#1e293b", fontFamily: "inherit" }}
        onFocus={() => {
          focused.current = true;
          selectMemo(memoData.id);
        }}
        onBlur={(e) => {
          focused.current = false;
          updateMemo(memoData.id, { text: e.target.value });
        }}
        placeholder={t("memo.placeholder")}
      />
    </div>
  );
}

export const MemoNode = memo(MemoNodeImpl);
