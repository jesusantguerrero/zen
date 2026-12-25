import DOMPurify from "dompurify";

/**
 * Cleans HTML from outside the app (e.g. Jira descriptions) before `v-html`.
 */
export const sanitizeHtml = (html?: string | null): string =>
  DOMPurify.sanitize(typeof html === "string" ? html : "", {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select"],
    FORBID_ATTR: ["style"],
  });
