import type { SearchHit, SearchMessageGroup } from "@livingbot/contracts";
import { useCallback, useEffect, useId, useState } from "react";
import type { ActivityListFilters } from "../../lib/activity-list-filters";
import { emptyActivityFilters } from "../../lib/activity-list-filters";
import { readActivityMode, writeActivityMode } from "../../lib/activity-mode";
import type { createSpaceRpc } from "../../lib/rpc";
import type { useShellNavigation } from "./use-shell-navigation";

export type SpaceSearchData = {
  /** The trimmed query these results answer, so highlighting matches the shown snippets. */
  query: string;
  conversations: SearchHit[];
  messageGroups: SearchMessageGroup[];
  files: SearchHit[];
};

const EMPTY_RESULTS: SpaceSearchData = {
  query: "",
  conversations: [],
  messageGroups: [],
  files: [],
};

/** The sidebar's search box: it filters the roster, searches the space, or filters runs in Activity. */
export function useSidebarSearch({
  rpc,
  navigate,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  navigate: ReturnType<typeof useShellNavigation>["navigate"];
}) {
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SpaceSearchData>(EMPTY_RESULTS);
  const [searchLoading, setSearchLoading] = useState(false);
  const [activityMode, setActivityMode] = useState(readActivityMode);
  const [activityFilters, setActivityFilters] = useState<ActivityListFilters>(emptyActivityFilters);
  const [activityFiltersExpanded, setActivityFiltersExpanded] = useState(false);
  const activityFiltersId = useId();
  const activityFilterCount =
    Number(activityFilters.status !== "all") +
    Number(Boolean(activityFilters.dateRange.from)) +
    Number(Boolean(activityFilters.dateRange.to));
  const toggleActivityMode = useCallback(() => {
    setQuery("");
    setActivityFilters(emptyActivityFilters());
    setActivityFiltersExpanded(false);
    setActivityMode((on) => {
      const next = !on;
      writeActivityMode(next);
      return next;
    });
  }, []);
  const spaceQuery = query.trim();
  const showSpaceSearch = !activityMode && spaceQuery.length > 0;

  useEffect(() => {
    if (!showSpaceSearch) {
      setSearchResults(EMPTY_RESULTS);
      setSearchLoading(false);
      return;
    }
    const abort = new AbortController();
    setSearchLoading(true);
    // Short pause so fast typing issues one request; old results stay on screen until the new ones arrive.
    const timer = window.setTimeout(() => {
      void rpc.search
        .query({ q: spaceQuery })
        .then((result) => {
          if (abort.signal.aborted) return;
          setSearchResults({
            query: spaceQuery,
            conversations: result.conversations ?? [],
            messageGroups: result.messageGroups ?? [],
            files: result.files ?? [],
          });
        })
        .catch(() => {
          if (!abort.signal.aborted) setSearchResults({ ...EMPTY_RESULTS, query: spaceQuery });
        })
        .finally(() => {
          if (!abort.signal.aborted) setSearchLoading(false);
        });
    }, 140);
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [showSpaceSearch, spaceQuery]);

  function jumpToSearchHit(hit: SearchHit) {
    setQuery("");
    setSearchResults(EMPTY_RESULTS);
    const params = new URLSearchParams();
    if (hit.messageId) params.set("m", hit.messageId);
    if (hit.routineId) params.set("routine", hit.routineId);
    // A hit inside a task session reopens that session; without it the sidebar would
    // land on the Bot's main thread and the message would be missing there.
    const sessionId = (hit as SearchHit & { taskSessionId?: string }).taskSessionId;
    if (sessionId) params.set("task", sessionId);
    navigate({
      pathname: hit.groupId ? `/app/g/${hit.groupId}` : `/app/${hit.botId}`,
      search: params.toString() ? `?${params.toString()}` : undefined,
    });
  }

  return {
    query,
    setQuery,
    searchResults,
    searchLoading,
    showSpaceSearch,
    jumpToSearchHit,
    activityMode,
    toggleActivityMode,
    activityFilters,
    setActivityFilters,
    activityFiltersExpanded,
    setActivityFiltersExpanded,
    activityFiltersId,
    activityFilterCount,
  };
}

export type SidebarSearch = ReturnType<typeof useSidebarSearch>;
