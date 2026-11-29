import { useEffect } from "react";
import { AppLayout } from "@/components/layout/AppLayout";
import { revealWindow } from "@/lib/desktop";
import { IconPackProvider } from "@/lib/icon-packs";
import { ThemeProvider } from "@/lib/themes";

export default function App() {
  useEffect(() => {
    revealWindow();
  }, []);

  return (
    <ThemeProvider>
      <IconPackProvider>
        <AppLayout />
      </IconPackProvider>
    </ThemeProvider>
  );
}
