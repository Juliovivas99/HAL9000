import type { Config } from "tailwindcss";

export default {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        hal: {
          bg: "#0b1020",
          panel: "#121a33",
          line: "#223055",
          text: "#e7ecff",
          muted: "#9aa7d6",
          accent: "#6ee7ff",
        },
      },
    },
  },
  plugins: [],
} satisfies Config;
