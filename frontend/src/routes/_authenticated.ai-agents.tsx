import { createFileRoute } from "@tanstack/react-router";
import { Agents } from "@/features/ai-agents/Agents";

export const Route = createFileRoute("/_authenticated/ai-agents")({
  head: () => ({
    meta: [
      { title: "AI Agents — Konvo" },
      {
        name: "description",
        content: "Let AI answer customers in your voice.",
      },
      { property: "og:title", content: "AI Agents — Konvo" },
      {
        property: "og:description",
        content: "Let AI answer customers in your voice.",
      },
    ],
  }),
  component: Agents,
});
