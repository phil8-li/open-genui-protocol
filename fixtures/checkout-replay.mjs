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

/**
 * Invalid multi-op batch whose first two operations are valid (price replace +
 * promo insert) and whose last operation removes a non-existent node. Must fail
 * atomically with SurfaceError("unknown_node") and leave the prior snapshot intact.
 */
export const checkoutFailedBatchEvent = {
  type: "surface.updated",
  data: {
    surfaceId: "checkout:order-1",
    baseRevision: 0,
    nextRevision: 1,
    patch: [
      {
        op: "replace",
        nodeId: "price",
        node: { id: "price", type: "text", text: "Total: $99.00 (uncommitted promo)" },
      },
      {
        op: "insert",
        parentId: "checkout:order-1",
        index: 2,
        node: { id: "promo-banner", type: "text", text: "Promo applied (should roll back)" },
      },
      {
        op: "remove",
        nodeId: "missing-promo",
      },
    ],
  },
}

/**
 * Synthetic scenario combining a live price update, sibling reordering, and a
 * selectable shipping options field whose labels and choices update dynamically.
 */
export const checkoutReorderOptionsEvents = [
  {
    type: "surface.started",
    data: {
      surfaceId: "checkout:reorder-1",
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
          {
            id: "shipping",
            type: "field",
            label: "Shipping speed",
            value: "standard",
            options: [
              { value: "standard", label: "Standard ($0)" },
              { value: "express", label: "Express ($12)" },
              { value: "overnight", label: "Overnight ($24)" },
            ],
          },
          { id: "confirm", type: "button", text: "Confirm order" },
        ],
      },
    },
  },
  {
    type: "surface.updated",
    data: {
      surfaceId: "checkout:reorder-1",
      baseRevision: 0,
      nextRevision: 1,
      patch: [
        {
          op: "replace",
          nodeId: "price",
          node: { id: "price", type: "text", text: "Total: $114.50 (seasonal discount applied)" },
        },
        {
          op: "replace",
          nodeId: "shipping",
          node: {
            id: "shipping",
            type: "field",
            label: "Shipping speed",
            value: "standard",
            options: [
              { value: "standard", label: "Standard ($0)" },
              { value: "express", label: "Express ($8 — Member rate)" },
              { value: "overnight", label: "Overnight ($24)" },
              { value: "pickup", label: "Store pickup ($0)" },
            ],
          },
        },
        { op: "remove", nodeId: "delivery-note" },
        {
          op: "insert",
          parentId: "checkout:reorder-1",
          index: 1,
          node: {
            id: "delivery-note",
            type: "field",
            label: "Delivery note",
            value: "",
            placeholder: "Gate code or drop-off instructions",
          },
        },
      ],
    },
  },
  {
    type: "surface.updated",
    data: {
      surfaceId: "checkout:reorder-1",
      baseRevision: 1,
      nextRevision: 2,
      patch: [
        { op: "remove", nodeId: "shipping" },
        {
          op: "insert",
          parentId: "checkout:reorder-1",
          index: 2,
          node: {
            id: "shipping",
            type: "field",
            label: "Shipping speed",
            value: "standard",
            options: [
              { value: "standard", label: "Standard ($0)" },
              { value: "express", label: "Express ($8 — Member rate)" },
              { value: "overnight", label: "Overnight ($24)" },
              { value: "pickup", label: "Store pickup ($0)" },
            ],
          },
        },
        {
          op: "insert",
          parentId: "checkout:reorder-1",
          index: 4,
          node: { id: "eta", type: "text", text: "Estimated arrival: Thursday" },
        },
      ],
    },
  },
  {
    type: "surface.completed",
    data: {
      surfaceId: "checkout:reorder-1",
      revision: 2,
    },
  },
]

/**
 * Synthetic conflict-and-resync stream containing a duplicate stale revision
 * and a forward revision gap, followed by a fresh surface.started resync snapshot.
 */
export const checkoutConflictEvents = [
  {
    type: "surface.started",
    data: {
      surfaceId: "checkout:conflict-1",
      revision: 0,
      root: {
        children: [
          { id: "heading", type: "heading", text: "Trail Jacket Checkout (Conflict Recovery)" },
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
      surfaceId: "checkout:conflict-1",
      baseRevision: 0,
      nextRevision: 1,
      patch: [
        {
          op: "replace",
          nodeId: "price",
          node: { id: "price", type: "text", text: "Total: $114.50 (rev 1 update)" },
        },
      ],
    },
  },
  {
    type: "surface.updated",
    data: {
      surfaceId: "checkout:conflict-1",
      baseRevision: 0,
      nextRevision: 1,
      patch: [
        {
          op: "replace",
          nodeId: "price",
          node: { id: "price", type: "text", text: "Total: $120.00 (stale duplicate)" },
        },
      ],
    },
  },
  {
    type: "surface.updated",
    data: {
      surfaceId: "checkout:conflict-1",
      baseRevision: 4,
      nextRevision: 5,
      patch: [
        {
          op: "replace",
          nodeId: "price",
          node: { id: "price", type: "text", text: "Total: $110.00 (forward revision gap)" },
        },
      ],
    },
  },
  {
    type: "surface.started",
    data: {
      surfaceId: "checkout:conflict-1",
      revision: 5,
      root: {
        children: [
          { id: "heading", type: "heading", text: "Trail Jacket Checkout (Resynced)" },
          { id: "price", type: "text", text: "Total: $109.00 (resynced at rev 5)" },
          { id: "eta", type: "text", text: "Estimated arrival: Wednesday" },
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
    type: "surface.completed",
    data: {
      surfaceId: "checkout:conflict-1",
      revision: 5,
    },
  },
]
