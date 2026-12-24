import { useLingui } from "@lingui/react/macro";
import { Button, Dialog, DialogClose, DialogContent, DialogTitle } from "@livingbot/ui-web";
import { X } from "lucide-react";

/**
 * A full-size look at a picture already on screen. The thumbnail stays the only control,
 * so it carries the cursor and the label; this only adds the enlarged view.
 */
export function ImageLightbox({
  src,
  name,
  open,
  onOpenChange,
}: {
  src: string | null | undefined;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  if (!src) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="w-auto max-w-none bg-transparent p-0 ring-0 sm:max-w-none"
      >
        <DialogTitle className="sr-only">{name}</DialogTitle>
        <DialogClose
          aria-label={t`Close image preview`}
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              className="absolute end-2 top-2 bg-background/80 text-foreground hover:bg-background"
            />
          }
        >
          <X />
        </DialogClose>
        <img
          src={src}
          alt={name}
          className="max-h-[85vh] max-w-[90vw] rounded-xl bg-white object-contain"
        />
      </DialogContent>
    </Dialog>
  );
}
