-- microBenchmark goes, with the runs asked for and the results kept, which no version after this reads.
DELETE FROM benchmark_runs WHERE suite = 'microbenchmark';
DELETE FROM benchmarks WHERE suite = 'microbenchmark';
