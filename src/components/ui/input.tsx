import * as React from "react"
import { cn } from "../../lib/utils"

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          // 16px text, so iPhones don't zoom in when it gets the focus
          "w-full min-h-12 px-3.5 rounded-[14px] border border-input bg-card text-base text-foreground placeholder:text-muted-foreground disabled:opacity-50",
          className
        )}
        ref={ref}
        {...props}
      />
    )
  }
)
Input.displayName = "Input"

export { Input }
