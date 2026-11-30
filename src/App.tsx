import { useEffect } from "react";
import { AppLayout } from "@/components/layout/AppLayout";
import { Toaster } from "@/components/ui/sonner";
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
        <Toaster position="top-right" closeButton />
      </IconPackProvider>
    </ThemeProvider>
  );
}
