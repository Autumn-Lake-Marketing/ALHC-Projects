"use client";

import { BellOff, FolderX, MoreHorizontal, Settings2, ListX } from "lucide-react";
import { MenuItem, Popover } from "@/components/popover";
import type { InboxItem } from "@alhc/core/api/inbox/model";
import { accessRequestOf } from "@alhc/core/access-requests";
import { inboxMuteTargets, type MuteScope } from "@alhc/core/notification-mutes";
import { notificationKindLabel, notificationKindOf } from "@alhc/core/notifications";

// Dec 3 batch 47 (note 12): an Inbox card's "…" menu — turn off notifications for this task, this project, or
// this type, and a way to Notification settings. Escape closes it (Popover); every row is a button.
export function InboxMuteMenu({
  item,
  onMute,
  onTurnOffKind,
  onOpenSettings,
}: {
  item: InboxItem;
  onMute: (scope: MuteScope) => void;
  onTurnOffKind: () => void;
  onOpenSettings: () => void;
}) {
  const targets = inboxMuteTargets(item);
  // Access requests always arrive (an Owner must see who asks to join), so muting wouldn't stop them.
  const mutable = !accessRequestOf(item.data);
  const kindLabel = notificationKindLabel(notificationKindOf(item));
  return (
    <Popover
      label={`More actions for “${item.taskTitle}”`}
      tooltip="More actions"
      align="end"
      panelClassName="w-64 p-1.5"
      buttonClassName="btn-icon size-6"
      button={<MoreHorizontal className="size-3.5" aria-hidden />}
    >
      {(close) => (
        <div data-inbox-mute-menu="">
          {mutable && targets.task ? (
            <MenuItem
              onClick={() => {
                close();
                onMute("task");
              }}
            >
              <BellOff className="size-3.5 shrink-0" aria-hidden />
              Turn off for this task
            </MenuItem>
          ) : null}
          {mutable && targets.project ? (
            <MenuItem
              onClick={() => {
                close();
                onMute("project");
              }}
            >
              <FolderX className="size-3.5 shrink-0" aria-hidden />
              <span className="min-w-0">
                <span className="block">Turn off for this project</span>
                <span className="block truncate text-xs text-zinc-500">{targets.project.name}</span>
              </span>
            </MenuItem>
          ) : null}
          <MenuItem
            onClick={() => {
              close();
              onTurnOffKind();
            }}
          >
            <ListX className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0">
              <span className="block">Turn off this type</span>
              <span className="block truncate text-xs text-zinc-500">{kindLabel}</span>
            </span>
          </MenuItem>
          <div role="separator" className="my-1 border-t border-zinc-100" />
          <MenuItem
            onClick={() => {
              close();
              onOpenSettings();
            }}
          >
            <Settings2 className="size-3.5 shrink-0" aria-hidden />
            Notification settings
          </MenuItem>
        </div>
      )}
    </Popover>
  );
}
