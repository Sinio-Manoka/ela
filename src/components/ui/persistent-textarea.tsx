import { useEffect, useRef, type ComponentProps, type RefObject } from "react";
import { Textarea } from "@/components/ui/textarea";
import { useLayoutPreference } from "@/hooks/use-layout-preference";

type Props = Omit<ComponentProps<typeof Textarea>, "ref"> & {
  preference: string;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
};

export function PersistentTextarea({ preference, style, inputRef, ...props }: Props) {
  const [height, saveHeight] = useLayoutPreference(preference);
  const internalRef = useRef<HTMLTextAreaElement>(null);
  const ref = inputRef ?? internalRef;

  useEffect(() => {
    const textarea = ref.current;
    if (!textarea) return;
    const observer = new ResizeObserver(() => {
      // The browser sets an inline height when the user drags the resize handle.
      if (textarea.style.height) saveHeight(textarea.style.height);
    });
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [ref, saveHeight]);

  return <Textarea {...props} ref={ref} style={{ ...style, height: height ?? style?.height }} />;
}
