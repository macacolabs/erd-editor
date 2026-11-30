"use client";
// Delete actions with confirmation.
import { confirmDialog } from "./app-stores";
import { getT } from "./i18n";
import { useErdStore } from "./store";

export async function confirmDeleteEntity(id: string): Promise<boolean> {
  const s = useErdStore.getState();
  const entity = s.entities.find((e) => e.id === id);
  if (!entity) return false;
  const t = getT();
  const ok = await confirmDialog({
    title: t("delete.entity.title"),
    message: t("delete.entity.message", { name: entity.name }),
    confirmText: t("common.delete"),
    danger: true,
  });
  if (ok) s.deleteEntity(id);
  return ok;
}

export async function confirmDeleteRelationship(id: string): Promise<boolean> {
  const s = useErdStore.getState();
  const rel = s.relationships.find((r) => r.id === id);
  if (!rel) return false;
  const t = getT();
  const ok = await confirmDialog({
    title: t("delete.relationship.title"),
    message: t("delete.relationship.message", {
      parent: s.entities.find((e) => e.id === rel.sourceId)?.name ?? "?",
      child: s.entities.find((e) => e.id === rel.targetId)?.name ?? "?",
    }),
    confirmText: t("common.delete"),
    danger: true,
  });
  if (ok) s.deleteRelationship(rel.id);
  return ok;
}

export async function confirmDeleteMemo(id: string): Promise<boolean> {
  const s = useErdStore.getState();
  const t = getT();
  const ok = await confirmDialog({
    title: t("delete.memo.title"),
    message: t("delete.memo.message"),
    confirmText: t("common.delete"),
    danger: true,
  });
  if (ok) {
    s.deleteMemo(id);
    s.selectMemo(null);
  }
  return ok;
}

export async function confirmDeleteMany(entityIds: string[], memoIds: string[]): Promise<boolean> {
  const s = useErdStore.getState();
  const t = getT();
  const ok = await confirmDialog({
    title: t("delete.many.title"),
    message: t("delete.many.message", { n: entityIds.length + memoIds.length }),
    confirmText: t("common.delete"),
    danger: true,
  });
  if (ok) s.deleteMany(entityIds, memoIds);
  return ok;
}
