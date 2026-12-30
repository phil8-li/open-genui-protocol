import type { Json, JsonObject } from "./surface-types.ts"

/** UTF-8 length. `quoted` adds the quotes and escapes of a JSON string. */
export function textBytes(text: string, quoted: boolean): number {
  let bytes = quoted ? 2 : 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 128) bytes += quoted && (c === 34 || c === 92) ? 2 : quoted && c < 32 ? 6 : 1
    else if (c < 2048) bytes += 2
    else if ((c & 0xfc00) === 0xd800 && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4
      i++
    } else bytes += 3
  }
  return bytes
}

/** Exact UTF-8 length of JSON. Stop early when a supplied limit is exceeded. */
export function jsonSize(value: Json, limit = Infinity): number {
  if (typeof value === "string") {
    if (value.length > limit) return Infinity
    let bytes = textBytes(value, true)
    for (let i = 0; i < value.length; i++) {
      const c = value.charCodeAt(i)
      if (c < 32) bytes -= c >= 8 && c <= 13 && c !== 11 ? 4 : 0
      // A lone half of a pair is written as an escape.
      else if ((c & 0xf800) === 0xd800) {
        if (c < 0xdc00 && (value.charCodeAt(i + 1) & 0xfc00) === 0xdc00) i++
        else bytes += 3
      }
    }
    return bytes
  }
  if (typeof value !== "object" || value === null) return String(value).length
  let bytes = 2, count = 0
  for (const key in value) {
    bytes += jsonSize((value as JsonObject)[key], limit - bytes) + (Array.isArray(value) ? 0 : jsonSize(key) + 1)
    if (bytes > limit) return Infinity
    count++
  }
  return bytes + Math.max(count - 1, 0)
}
