import { useState } from "react";

export function useStageFiles(files: readonly string[]) {
  const [included, setIncluded] = useState(() => new Set(files));
  const all = included.size === files.length;
  return {
    all,
    included,
    toggleAll: () => setIncluded(new Set(all ? [] : files)),
    toggle: (file: string) =>
      setIncluded((current) => {
        const next = new Set(current);
        if (next.has(file)) next.delete(file);
        else next.add(file);
        return next;
      }),
  };
}
