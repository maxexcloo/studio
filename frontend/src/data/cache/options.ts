// Option factories typed on query-core. solid-query's own helpers lack the overload that excludes
// `skipToken` from `queryFn`, so their results don't fit `useQuery`; these keep that overload, whose
// order also lets `queryFn`, not `getNextPageParam`, decide the data type.
import type {
  DataTag,
  DefaultError,
  InfiniteData,
  InfiniteQueryObserverOptions,
  InitialDataFunction,
  MutationObserverOptions,
  NonUndefinedGuard,
  OmitKeyof,
  QueryKey,
  QueryObserverOptions,
  SkipToken,
} from "@tanstack/query-core";

interface Options<
  TQueryFnData,
  TError,
  TData,
  TQueryKey extends QueryKey,
> extends QueryObserverOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey> {}
interface InfiniteOptions<
  TQueryFnData,
  TError,
  TData,
  TQueryKey extends QueryKey,
  TPageParam,
> extends InfiniteQueryObserverOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam> {}

type Defined<T> = { initialData: NonUndefinedGuard<T> | (() => NonUndefinedGuard<T>) };
type Undefined<T> = {
  initialData?: undefined | NonUndefinedGuard<T> | InitialDataFunction<NonUndefinedGuard<T>>;
};
type NoSkip<T extends { queryFn?: unknown }> = OmitKeyof<T, "queryFn"> & {
  queryFn?: Exclude<T["queryFn"], SkipToken | undefined>;
};
type Tagged<TQueryKey, TValue, TError> = { queryKey: DataTag<TQueryKey, TValue, TError> };

export function queryOptions<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: Options<TQueryFnData, TError, TData, TQueryKey> & Defined<TQueryFnData>,
): typeof options & Tagged<TQueryKey, TQueryFnData, TError>;
export function queryOptions<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: NoSkip<Options<TQueryFnData, TError, TData, TQueryKey>>,
): typeof options & Tagged<TQueryKey, TQueryFnData, TError>;
export function queryOptions<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: Options<TQueryFnData, TError, TData, TQueryKey> & Undefined<TQueryFnData>,
): typeof options & Tagged<TQueryKey, TQueryFnData, TError>;
export function queryOptions(options: unknown) {
  return options;
}

export function infiniteQueryOptions<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: InfiniteOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam> &
    Defined<InfiniteData<TQueryFnData, TPageParam>>,
): typeof options & Tagged<TQueryKey, InfiniteData<TQueryFnData, TPageParam>, TError>;
export function infiniteQueryOptions<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: NoSkip<InfiniteOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam>>,
): typeof options & Tagged<TQueryKey, InfiniteData<TQueryFnData, TPageParam>, TError>;
export function infiniteQueryOptions<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: InfiniteOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam> &
    Undefined<InfiniteData<TQueryFnData, TPageParam>>,
): typeof options & Tagged<TQueryKey, InfiniteData<TQueryFnData, TPageParam>, TError>;
export function infiniteQueryOptions(options: unknown) {
  return options;
}

export function mutationOptions<
  TData = unknown,
  TError = DefaultError,
  TVariables = void,
  TOnMutateResult = unknown,
>(options: MutationObserverOptions<TData, TError, TVariables, TOnMutateResult>) {
  return options;
}
