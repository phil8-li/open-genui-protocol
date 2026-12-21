/**
 * Synthetic replay fixture demonstrating a live price update while the user edits
 * a delivery note field, followed by stream completion (or an alternate failure).
 */
export const checkoutEvents = [
  {
    type: "surface.started",
    data: {
      surfaceId: "checkout:order-1",
      revision: 0,
      root: {
        children: [
          { id: "heading", type: "heading", text: "Trail Jacket Checkout" },
          { id: "price", type: "text", text: "Total: $128.00" },
          {
            id: "delivery-note",
            type: "field",
            label: "Delivery note",
            value: "",
            placeholder: "Gate code or drop-off instructions",
          },
          { id: "confirm", type: "button", text: "Confirm order" },
        ],
      },
    },
  },
  {
    type: "surface.updated",
    data: {
      surfaceId: "checkout:order-1",
      baseRevision: 0,
      nextRevision: 1,
      patch: [
        {
          op: "replace",
          nodeId: "price",
          node: { id: "price", type: "text", text: "Total: $114.50 (seasonal discount applied)" },
        },
      ],
    },
  },
  {
    type: "surface.updated",
    data: {
      surfaceId: "checkout:order-1",
      baseRevision: 1,
      nextRevision: 2,
      patch: [
        {
          op: "insert",
          parentId: "checkout:order-1",
          index: 2,
          node: { id: "eta", type: "text", text: "Estimated arrival: Thursday" },
        },
      ],
    },
  },
  {
    type: "surface.completed",
    data: {
      surfaceId: "checkout:order-1",
      revision: 2,
    },
  },
]

export const checkoutFailedEvents = [
  ...checkoutEvents.slice(0, 3),
  {
    type: "surface.failed",
    data: {
      surfaceId: "checkout:order-1",
      revision: 2,
      error: {
        code: "pricing_unavailable",
        message: "Live inventory check timed out; retry checkout.",
      },
    },
  },
]
