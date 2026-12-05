const chronologySortLabels = {
  newest: "Newest First",
  oldest: "Oldest First",
};

export const galleryCollectionSortLabels = {
  ...chronologySortLabels,
  most: "Most Items",
  fewest: "Fewest Items",
  name: "Name A–Z",
  nameReverse: "Name Z–A",
};
export type GalleryCollectionSort = keyof typeof galleryCollectionSortLabels;

export const ratingSortLabels = {
  liked: "Liked First",
  disliked: "Disliked First",
};

export const gallerySortGroups = [chronologySortLabels, ratingSortLabels];
export const gallerySortLabels = { ...chronologySortLabels, ...ratingSortLabels };
export type GallerySort = keyof typeof gallerySortLabels;

export const galleryReviewSortLabels = {
  ...chronologySortLabels,
  random: "Random",
  variety: "Variety",
};
export type GalleryReviewSort = keyof typeof galleryReviewSortLabels;

export const seededReviewSort = (sort: string): sort is "random" | "variety" =>
  sort === "random" || sort === "variety";
