import type { Config } from "tailwindcss";

export default {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        hal: {
          bg: "#0A0A0A", // Deeper, more neutral dark
          panel: "#141414", // Subtle elevation
          line: "#262626", // Neutral border
          text: "#F5F5F5", // Off-white text for less eye strain
          muted: "#A3A3A3", // Neutral muted text
          accent: "#38BDF8", // Modern Cyan/Blue accent (like Cursor/Linear)
          accentGlow: "rgba(56, 189, 248, 0.15)",
        },
      },
      backgroundImage: {
        'glass-gradient': 'linear-gradient(180deg, rgba(20, 20, 20, 0.7) 0%, rgba(10, 10, 10, 0.8) 100%)',
      },
      boxShadow: {
        'glass': '0 4px 30px rgba(0, 0, 0, 0.5)',
        'panel': '0 1px 3px rgba(0,0,0,0.4), 0 1px 2px rgba(0,0,0,0.2)',
      },
      animation: {
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      }
    },
  },
  plugins: [],
} satisfies Config;
