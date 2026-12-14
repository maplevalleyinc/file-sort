import * as React from "react"
import { cn } from "@/lib/utils"
import { Loader2 } from "lucide-react"

export interface SpinnerProps extends React.SVGAttributes<SVGSVGElement> {
  size?: "sm" | "md" | "lg" | "icon"
}

const Spinner = React.forwardRef<SVGSVGElement, SpinnerProps>(({ className, size = "md", ...props }, ref) => {
  const sizeClasses = {
    sm: "h-4 w-4",
    md: "h-6 w-6",
    lg: "h-8 w-8",
    icon: "h-5 w-5",
  }

  return (
    <Loader2
      ref={ref}
      className={cn("animate-spin text-muted-foreground", sizeClasses[size], className)}
      {...props}
    />
  )
})
Spinner.displayName = "Spinner"

export { Spinner }