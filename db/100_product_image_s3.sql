-- Product photos can live in the vamaa-uploads S3 bucket instead of a bytea in the row.
-- s3_key is the object key in the bucket. The photo is still served through
-- /api/shop/product-image/<uid>, which fetches it from S3 with the instance's IAM role
-- (the bucket is private). `data` stays as a fallback for rows not yet moved to S3.
alter table fp_product_image add column if not exists s3_key text;
