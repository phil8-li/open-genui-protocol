// Only local recovery starts need both checks. No marker travels on the wire.
export const recoveryStarts = new WeakSet<object>()
