import { useQuery } from "@tanstack/react-query";
import type { Settings } from "../backend.d";
import { useActor } from "./useActor";

export function useGetSettings() {
  const { actor, isFetching } = useActor();
  return useQuery<Settings>({
    queryKey: ["settings"],
    queryFn: async () => {
      if (!actor) throw new Error("No actor");
      return actor.getSettings();
    },
    enabled: !!actor && !isFetching,
    refetchInterval: 30000,
  });
}
