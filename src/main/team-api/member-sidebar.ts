import {
  SIDEBAR_PEOPLE_SECTION_ID,
  SIDEBAR_UNASSIGNED_SECTION_ID,
  type SidebarLayoutAction,
  type SidebarLayoutSnapshot,
  sidebarFolderAncestors,
  sidebarFolderParents,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import type { TeamApiSidebarLayout } from "./dependencies";
import { HttpError } from "./http-error";

export interface SidebarChats {
  existing: ReadonlySet<string>;
  visible: ReadonlySet<string>;
  listed: ReadonlySet<string>;
}

export type SidebarLayoutForMember = Pick<
  TeamApiSidebarLayout,
  "getSnapshot" | "mutate" | "removeAgent" | "withProfileAssignment"
> & {
  view(layout: SidebarLayoutSnapshot): SidebarLayoutSnapshot;
  requireSection(sectionId: string): void;
};

export function sidebarForAdmin(layout: TeamApiSidebarLayout): SidebarLayoutForMember {
  return {
    getSnapshot: () => layout.getSnapshot(),
    mutate: (action, agentIds) => layout.mutate(action, agentIds),
    removeAgent: (agentId) => layout.removeAgent(agentId),
    withProfileAssignment: (sectionId, operation) => layout.withProfileAssignment(sectionId, operation),
    view: (snapshot) => snapshot,
    requireSection: () => undefined,
  };
}

export function sidebarForMember(
  layout: TeamApiSidebarLayout,
  memberId: string,
  chats: () => SidebarChats,
): SidebarLayoutForMember {
  const view = (snapshot: SidebarLayoutSnapshot) => memberView(snapshot, chats(), layout.sectionsCreatedBy(memberId));
  return {
    getSnapshot: () => view(layout.getSnapshot()),
    mutate: (action, agentIds) =>
      layout
        .mutate(action, agentIds, {
          memberId,
          permit: (current) => memberAction(current, view(current), chats(), action),
        })
        .pipe(Effect.map(view)),
    removeAgent: (agentId) => layout.removeAgent(agentId),
    withProfileAssignment: (sectionId, operation) => layout.withProfileAssignment(sectionId, operation),
    view,
    requireSection: (sectionId) => {
      requireShownSection(view(layout.getSnapshot()), sectionId);
    },
  };
}

function memberView(
  layout: SidebarLayoutSnapshot,
  { existing, visible, listed }: SidebarChats,
  own: ReadonlySet<string>,
): SidebarLayoutSnapshot {
  const parents = sidebarFolderParents(layout);
  const shown = new Set<string>();
  const closed = new Set<string>();
  for (const [chatId, sectionId] of Object.entries(layout.agentAssignments)) {
    const chain = [...sidebarFolderAncestors(parents, sectionId), sectionId];
    if (listed.has(chatId)) for (const id of chain) shown.add(id);
    else if (existing.has(chatId) && !visible.has(chatId)) for (const id of chain) closed.add(id);
  }
  for (const sectionId of layout.order) {
    if (!own.has(sectionId) || closed.has(sectionId)) continue;
    const parentId = parents.get(sectionId);
    if (parentId === undefined || shown.has(parentId)) shown.add(sectionId);
  }
  return {
    revision: layout.revision,
    sections: layout.sections.filter((section) => shown.has(section.id)),
    order: layout.order.filter((id) => shown.has(id) || isBuiltInSection(id)),
    agentAssignments: Object.fromEntries(
      Object.entries(layout.agentAssignments).filter(
        ([chatId, sectionId]) => visible.has(chatId) && shown.has(sectionId),
      ),
    ),
    agentOrder: layout.agentOrder.filter((chatId) => visible.has(chatId)),
  };
}

function memberAction(
  current: SidebarLayoutSnapshot,
  view: SidebarLayoutSnapshot,
  { existing, visible }: SidebarChats,
  action: SidebarLayoutAction,
): SidebarLayoutAction {
  for (const chatId of [
    "agentId" in action ? action.agentId : undefined,
    "beforeAgentId" in action ? action.beforeAgentId : undefined,
  ]) {
    if (chatId && !visible.has(chatId)) throw new HttpError(404, sourceText("error.team.agentNotFound"));
  }
  for (const sectionId of [
    "sectionId" in action ? action.sectionId : undefined,
    "parentId" in action ? action.parentId : undefined,
    "beforeSectionId" in action ? action.beforeSectionId : undefined,
  ]) {
    if (sectionId) requireShownSection(view, sectionId);
  }
  if (action.type === "delete") {
    const holdsHiddenChat = Object.entries(current.agentAssignments).some(
      ([chatId, sectionId]) => sectionId === action.sectionId && existing.has(chatId) && !visible.has(chatId),
    );
    const holdsHiddenSection = [...sidebarFolderParents(current)].some(
      ([childId, parentId]) => parentId === action.sectionId && !view.order.includes(childId),
    );
    if (holdsHiddenChat || holdsHiddenSection) throw new HttpError(403, sourceText("error.team.adminRequired"));
  }
  if (action.type !== "move") return action;
  const offset = (action.direction === "up" ? -1 : 1) * (action.steps ?? 1);
  const target = view.order[view.order.indexOf(action.sectionId) + offset];
  const distance = target === undefined ? 0 : current.order.indexOf(target) - current.order.indexOf(action.sectionId);
  return {
    type: "move",
    sectionId: action.sectionId,
    direction: distance < 0 ? "up" : "down",
    steps: Math.abs(distance),
  };
}

function requireShownSection(view: SidebarLayoutSnapshot, sectionId: string): void {
  if (!view.order.includes(sectionId)) throw new HttpError(404, "Unknown sidebar section.");
}

function isBuiltInSection(sectionId: string): boolean {
  return sectionId === SIDEBAR_PEOPLE_SECTION_ID || sectionId === SIDEBAR_UNASSIGNED_SECTION_ID;
}
