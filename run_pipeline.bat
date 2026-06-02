@echo off
rem Regenerate data\planets.json from the live NASA Exoplanet Archive.
python -m pipeline.ingest             & rem NASA TAP    -> data\ps_raw.parquet
python -m pipeline.clean              & rem coalesce    -> data\ps_cleaned.parquet
python -m pipeline.estimator.main     & rem estimate    -> data\planets.json
