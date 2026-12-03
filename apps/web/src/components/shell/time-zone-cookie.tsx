"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { saveMyTimeZone } from "@/lib/actions/me";
import { TIME_ZONE_COOKIE } from "@/lib/timezone-shared";

// Dec 3 batch 47 (note 14): the zone last saved to the person's profile from this browser (date-only reminders
// fire at 9:00 AM in it). Per browser, so a new zone is saved once.
const SAVED_ZONE_KEY = "alhc.tz.saved";

function saveZoneOnce(zone: string) {
  try {
    if (window.localStorage.getItem(SAVED_ZONE_KEY) === zone) return;
  } catch {
    // Storage blocked: save anyway (cheap and idempotent).
  }
  void saveMyTimeZone(zone).then((result) => {
    if (result.error) return;
    try {
      window.localStorage.setItem(SAVED_ZONE_KEY, zone);
    } catch {
      // ignore
    }
  });
}

// Shares the browser's time zone with the server so view filters like "Due today" match the
// viewer's calendar. Re-renders once when it changes (e.g. first visit, travel).
export function TimeZoneCookie() {
  const router = useRouter();
  useEffect(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!zone) return;
    saveZoneOnce(zone);
    const current = document.cookie
      .split("; ")
      .find((c) => c.startsWith(`${TIME_ZONE_COOKIE}=`))
      ?.slice(TIME_ZONE_COOKIE.length + 1);
    if (current && decodeURIComponent(current) === zone) return;
    document.cookie = `${TIME_ZONE_COOKIE}=${encodeURIComponent(zone)}; path=/; max-age=31536000; samesite=lax`;
    router.refresh();
  }, [router]);
  return null;
}
