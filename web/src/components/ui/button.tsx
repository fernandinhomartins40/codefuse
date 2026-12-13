import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

// Só um botão "solido" por vez na área principal (regra do PRD).
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-lg border px-3 py-1.5 text-[13px] leading-5 whitespace-nowrap transition-opacity max-md:min-h-11",
  {
    variants: {
      variant: {
        contorno: "border-line-strong bg-transparent hover:bg-raised",
        solido: "border-fg bg-fg text-bg hover:opacity-90",
      },
    },
    defaultVariants: { variant: "contorno" },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, type = "button", ...props }, ref) => (
    <button ref={ref} type={type} className={cn(buttonVariants({ variant }), className)} {...props} />
  ),
);
Button.displayName = "Button";
