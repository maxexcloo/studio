/** iPhone has no gallery keys; selection and search are on screen. */
export const useGalleryKeys = (_keys: {
  active: boolean;
  onEscape?: () => void;
  onSearch: () => void;
  onSelectAll: () => void;
}) => undefined;
