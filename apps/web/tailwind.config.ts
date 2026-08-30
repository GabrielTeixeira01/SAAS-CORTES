import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        ink: "#090b0e",
        panel: "#11151a",
        acid: "#ffffff",
        cyan: "#6fe7f2",
      },
      boxShadow: {
        glow: "0 0 50px rgba(255, 255, 255, 0.10)",
      },
      animation: {
        "soft-pulse": "soft-pulse 2.4s ease-in-out infinite",
      },
      keyframes: {
        "soft-pulse": {
          "0%, 100%": { opacity: "0.45" },
          "50%": { opacity: "1" },
        },
      },
    },
  },
  plugins: [],
};

export default config;
