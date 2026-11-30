import { createFileRoute } from "@tanstack/react-router";
import { Crm } from "@/features/crm/Crm";

export const Route = createFileRoute("/_authenticated/crm")({
  head: () => ({
    meta: [
      { title: "CRM — Konvo" },
      { name: "description", content: "Call enquiry details captured by your AI agent." },
      { property: "og:title", content: "CRM — Konvo" },
      {
        property: "og:description",
        content: "Call enquiry details captured by your AI agent.",
      },
    ],
  }),
  component: Crm,
});
