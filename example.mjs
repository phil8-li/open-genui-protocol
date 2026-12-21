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
console.log(apply(state, finish))
