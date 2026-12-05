// Every administration page body in one chunk, loaded when the first opens: they share their data
// modules, which separate chunks would hoist into the bundle every page loads up front.
export { default as AccountList } from "./AccountList";
export { default as DreamPolicy } from "./DreamPolicy";
export { default as GalleryUpkeep } from "./GalleryUpkeep";
export { default as GroupList } from "./GroupList";
export { default as ModelPolicy } from "./ModelPolicy";
export { default as UsageStatistics } from "./UsageStatistics";
export { default as WorkDefaults } from "./WorkDefaults";
