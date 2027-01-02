import {
  BookOpen,
  Sprout,
  Leaf,
  CloudRain,
  Plane,
  Map,
  Mountain,
  Wallet,
  CreditCard,
  Headphones,
  Camera,
  House,
  Palette,
  Gamepad2,
  Database,
  Server,
  Globe,
  Smartphone,
  Terminal,
  ChartColumn,
  Utensils,
  Heart,
  Calendar,
  ShoppingCart,
  Lock,
  Mail,
  Bird,
  Folder,
  Bug,
  CircleQuestionMark,
  Eye,
  FlaskConical,
  GitCommitHorizontal,
  GitPullRequest,
  Lightbulb,
  ListChecks,
  MessageSquare,
  RefreshCw,
  Rocket,
  RotateCcwClock,
  Search,
  Star,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useEffect } from "react";
import { create } from "zustand";
import type { IconColor } from "@tuki/protocol";
import { componentName } from "./search";
import "./icon-picker.css";

// These ship with the workspace. The full set loads only when it is needed.
const bundled: Record<string, LucideIcon> = {
  "message-square": MessageSquare,
  "circle-question-mark": CircleQuestionMark,
  "rotate-ccw-clock": RotateCcwClock,
  "list-checks": ListChecks,
  search: Search,
  eye: Eye,
  bug: Bug,
  "flask-conical": FlaskConical,
  wrench: Wrench,
  "git-commit-horizontal": GitCommitHorizontal,
  "git-pull-request": GitPullRequest,
  "book-open": BookOpen,
  lightbulb: Lightbulb,
  rocket: Rocket,
  "refresh-cw": RefreshCw,
  star: Star,
};
export const suggestedIcons = Object.keys(bundled);
const projectIcons: Record<string, LucideIcon> = {
  sprout: Sprout,
  leaf: Leaf,
  "cloud-rain": CloudRain,
  plane: Plane,
  map: Map,
  mountain: Mountain,
  wallet: Wallet,
  "credit-card": CreditCard,
  headphones: Headphones,
  camera: Camera,
  house: House,
  palette: Palette,
  "gamepad-2": Gamepad2,
  database: Database,
  server: Server,
  globe: Globe,
  smartphone: Smartphone,
  terminal: Terminal,
  "chart-column": ChartColumn,
  utensils: Utensils,
  heart: Heart,
  calendar: Calendar,
  "shopping-cart": ShoppingCart,
  lock: Lock,
  mail: Mail,
  bird: Bird,
  folder: Folder,
};

const useIconSet = create<{ icons?: Record<string, unknown>; failed?: boolean }>(() => ({}));
let loading: Promise<void> | undefined;
export function loadIcons() {
  loading ??= import("./iconSet").then(
    ({ icons }) => useIconSet.setState({ icons, failed: false }),
    (error: unknown) => {
      loading = undefined;
      useIconSet.setState({ failed: true });
      throw error;
    },
  );
  return loading;
}

export function AppIcon({ name, color = "default" }: { name: string; color?: IconColor }) {
  const { icons, failed } = useIconSet();
  const included = Object.hasOwn(bundled, name)
    ? bundled[name]
    : Object.hasOwn(projectIcons, name)
      ? projectIcons[name]
      : undefined;
  const missing = !included && !icons;
  useEffect(() => {
    // Keep the stand-in if this fails. Opening the picker tries again.
    if (missing) loadIcons().catch(() => {});
  }, [missing]);
  const found = included ?? (icons?.[componentName(name)] as LucideIcon | undefined);
  const Icon = found ?? MessageSquare;
  return (
    <Icon
      aria-hidden
      className="app-icon"
      data-color={color}
      // Hold the space without flashing the wrong picture while the set loads.
      data-loading={(missing && !failed) || undefined}
    />
  );
}
