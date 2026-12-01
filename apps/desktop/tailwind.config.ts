import type { Config } from "tailwindcss";

export default {
  darkMode: "class",
  content: ["./src/**/*.{ts,tsx}", "./index.html"],
  theme: {
    extend: {
      // As cores vêm das variáveis --docid-*-rgb (styles.css), que mudam com o tema; o <alpha-value>
      // deixa usar bg-docid-error/10 e afins.
      colors: {
        docid: {
          "bg": "rgb(var(--docid-bg-rgb) / <alpha-value>)",
          "background": "rgb(var(--docid-bg-rgb) / <alpha-value>)",
          "surface": "rgb(var(--docid-surface-rgb) / <alpha-value>)",
          "surface-low": "rgb(var(--docid-surface-low-rgb) / <alpha-value>)",
          "surface-lowest": "rgb(var(--docid-surface-lowest-rgb) / <alpha-value>)",
          "surface-high": "rgb(var(--docid-surface-high-rgb) / <alpha-value>)",
          "surface-highest": "rgb(var(--docid-surface-highest-rgb) / <alpha-value>)",
          "border": "rgb(var(--docid-border-rgb) / <alpha-value>)",
          "outline": "rgb(var(--docid-outline-rgb) / <alpha-value>)",
          "text": "rgb(var(--docid-text-rgb) / <alpha-value>)",
          "muted": "rgb(var(--docid-muted-rgb) / <alpha-value>)",
          "primary": "rgb(var(--docid-primary-rgb) / <alpha-value>)",
          "primary-soft": "rgb(var(--docid-primary-soft-rgb) / <alpha-value>)",
          "link": "rgb(var(--docid-link-rgb) / <alpha-value>)",
          "secondary": "rgb(var(--docid-secondary-rgb) / <alpha-value>)",
          "secondary-container": "rgb(var(--docid-secondary-container-rgb) / <alpha-value>)",
          "tertiary": "rgb(var(--docid-tertiary-rgb) / <alpha-value>)",
          "error": "rgb(var(--docid-error-rgb) / <alpha-value>)",
          "on-secondary": "rgb(var(--docid-on-secondary-rgb) / <alpha-value>)",
          "on-error": "rgb(var(--docid-on-error-rgb) / <alpha-value>)",
          "on-tertiary": "rgb(var(--docid-on-tertiary-rgb) / <alpha-value>)",
          "field": "rgb(var(--docid-field-rgb) / <alpha-value>)",
        },
      },
      fontFamily: {
        sans: ["Inter", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "monospace"],
      },
    },
  },
} satisfies Config;
