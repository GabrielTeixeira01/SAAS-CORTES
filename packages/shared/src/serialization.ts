/** JSON.stringify helper for Prisma BigInt/Decimal values in API responses. */
export function toJsonSafe<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === "bigint") return item.toString();
      if (
        item !== null &&
        typeof item === "object" &&
        "toJSON" in item &&
        typeof (item as { toJSON?: unknown }).toJSON === "function"
      ) {
        return (item as { toJSON: () => unknown }).toJSON();
      }
      return item;
    }),
  ) as T;
}
