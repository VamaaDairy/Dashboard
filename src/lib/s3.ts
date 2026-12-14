import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

// The vamaa-uploads bucket (private). On the server the AWS SDK picks up credentials from the
// EC2 instance's IAM role (vamaa-ec2-role) via IMDS - no keys are stored in the app.
const REGION = process.env.AWS_REGION ?? "ap-southeast-2";
export const S3_BUCKET = process.env.S3_BUCKET ?? "vamaa-uploads-709037693401";

let _client: S3Client | null = null;
function client(): S3Client {
  return (_client ??= new S3Client({ region: REGION }));
}

/** Fetch an object's bytes + content type, or null if it is missing / unreadable. */
export async function s3GetObject(key: string): Promise<{ bytes: Buffer; mime: string } | null> {
  try {
    const res = await client().send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: key }));
    if (!res.Body) return null;
    const bytes = Buffer.from(await res.Body.transformToByteArray());
    return { bytes, mime: res.ContentType ?? "application/octet-stream" };
  } catch {
    return null;
  }
}

/** Upload bytes to the bucket under `key`. */
export async function s3PutObject(key: string, bytes: Buffer, mime: string): Promise<void> {
  await client().send(new PutObjectCommand({ Bucket: S3_BUCKET, Key: key, Body: bytes, ContentType: mime }));
}
