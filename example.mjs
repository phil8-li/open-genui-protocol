import { apply } from "./dist/index.js"
export const start = {
  type: "surface.started",
  data: {
    surfaceId: "card",
    revision: 0,
    root: {
      children: [
        { id: "title", type: "heading", text: "Outdoor forecast" },
        { id: "rain", type: "text", text: "Rain expected at noon." },
        { id: "more", type: "button", text: "Show hourly forecast" },
      ],
    },
  },
}
export const finish = { type: "surface.completed", data: { surfaceId: "card", revision: 0 } }
export const state = apply(undefined, start)

const isMain =
  typeof import.meta.main === "boolean"
    ? import.meta.main
    : typeof process !== "undefined" &&
      Array.isArray(process.argv) &&
      typeof process.argv[1] === "string" &&
      decodeURIComponent(new URL(import.meta.url).pathname) === process.argv[1]

if (isMain) {
  console.log(apply(state, finish))
}
