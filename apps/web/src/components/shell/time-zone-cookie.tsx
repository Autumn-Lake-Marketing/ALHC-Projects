"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useShellMemberId } from "@/components/shell/shell-context";
import { saveMyTimeZone } from "@/lib/actions/me";
import { TIME_ZONE_COOKIE } from "@/lib/timezone-shared";

// Dec 3 batch 47 (note 14): the zone last saved to the person's profile from this browser (date-only reminders
// fire at 9:00 AM in it). Per person and browser (review F12: a second account signing in on the same browser
// gets its own zone saved), so a new zone is saved once each.
export const savedZoneKey = (memberId: string) => `alhc.tz.saved.${memberId}`;

function saveZoneOnce(zone: string, memberId: string) {
  const key = savedZoneKey(memberId);
  try {
    if (window.localStorage.getItem(key) === zone) return;
  } catch {
    // Storage blocked: save anyway (cheap and idempotent).
  }
  void saveMyTimeZone(zone).then((result) => {
    if (result.error) return;
    try {
      window.localStorage.setItem(key, zone);
    } catch {
      // ignore
    }
  });
}

// Shares the browser's time zone with the server so view filters like "Due today" match the
// viewer's calendar. Re-renders once when it changes (e.g. first visit, travel).
export function TimeZoneCookie() {
  const router = useRouter();
  const memberId = useShellMemberId();
  useEffect(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!zone) return;
    if (memberId) saveZoneOnce(zone, memberId);
    const current = document.cookie
      .split("; ")
      .find((c) => c.startsWith(`${TIME_ZONE_COOKIE}=`))
      ?.slice(TIME_ZONE_COOKIE.length + 1);
    if (current && decodeURIComponent(current) === zone) return;
    document.cookie = `${TIME_ZONE_COOKIE}=${encodeURIComponent(zone)}; path=/; max-age=31536000; samesite=lax`;
    router.refresh();
  }, [router, memberId]);
  return null;
}
