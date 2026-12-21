import { createFileRoute } from "@tanstack/react-router";
import { CommentAutomation } from "@/features/comment-automation/CommentAutomation";

export const Route = createFileRoute("/_authenticated/comment-automation")({
  head: () => ({
    meta: [
      { title: "Comment Automation — Konvo" },
      {
        name: "description",
        content: "Auto-reply to Instagram comments on WhatsApp, DM, or publicly.",
      },
      { property: "og:title", content: "Comment Automation — Konvo" },
      {
        property: "og:description",
        content: "Auto-reply to Instagram comments on WhatsApp, DM, or publicly.",
      },
    ],
  }),
  component: CommentAutomation,
});
