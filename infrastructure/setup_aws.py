"""
AWS Infrastructure Setup for Artist Store
Uses DynamoDB (free tier) — same as IoT project
"""
import json
import boto3

AWS_REGION = "us-east-1"
PROJECT_NAME = "artist-store"

def create_dynamodb_table(dynamodb):
    """Create DynamoDB table with single-table design"""
    table_name = f"{PROJECT_NAME}"
    print(f"\nCreating DynamoDB table: {table_name}...")
    try:
        dynamodb.create_table(
            TableName=table_name,
            KeySchema=[
                {'AttributeName': 'pk', 'KeyType': 'HASH'},
                {'AttributeName': 'sk', 'KeyType': 'RANGE'}
            ],
            AttributeDefinitions=[
                {'AttributeName': 'pk', 'AttributeType': 'S'},
                {'AttributeName': 'sk', 'AttributeType': 'S'},
                {'AttributeName': 'gsi1pk', 'AttributeType': 'S'},
                {'AttributeName': 'gsi1sk', 'AttributeType': 'S'}
            ],
            GlobalSecondaryIndexes=[
                {
                    'IndexName': 'GSI1',
                    'KeySchema': [
                        {'AttributeName': 'gsi1pk', 'KeyType': 'HASH'},
                        {'AttributeName': 'gsi1sk', 'KeyType': 'RANGE'}
                    ],
                    'Projection': {'ProjectionType': 'ALL'}
                }
            ],
            BillingMode='PAY_PER_REQUEST',
            Tags=[{'Key': 'Project', 'Value': PROJECT_NAME}]
        )
        waiter = dynamodb.get_waiter('table_exists')
        waiter.wait(TableName=table_name)
        print(f"  Table {table_name} created!")
    except dynamodb.exceptions.ResourceInUseException:
        print(f"  Table {table_name} already exists")

def create_s3_buckets(s3):
    """Create S3 buckets for frontend and assets"""
    print("\nCreating S3 buckets...")
    buckets = {
        f"{PROJECT_NAME}-frontend": {"public": True},
        f"{PROJECT_NAME}-assets": {"public": False},
    }
    for bucket_name, config in buckets.items():
        try:
            if AWS_REGION == "us-east-1":
                s3.create_bucket(Bucket=bucket_name)
            else:
                s3.create_bucket(Bucket=bucket_name, CreateBucketConfiguration={"LocationConstraint": AWS_REGION})
            s3.put_bucket_tagging(Bucket=bucket_name, Tagging={"TagSet": [{"Key": "Project", "Value": PROJECT_NAME}]})
            if config["public"]:
                s3.put_bucket_website(Bucket=bucket_name, WebsiteConfiguration={"IndexDocument": {"Suffix": "index.html"}, "ErrorDocument": {"Key": "index.html"}})
                policy = {"Version": "2012-10-17", "Statement": [{"Sid": "PublicReadGetObject", "Effect": "Allow", "Principal": "*", "Action": "s3:GetObject", "Resource": f"arn:aws:s3:::{bucket_name}/*"}]}
                s3.put_bucket_policy(Bucket=bucket_name, Policy=json.dumps(policy))
            print(f"  Created: {bucket_name}")
        except s3.exceptions.BucketAlreadyOwnedByYou:
            print(f"  Already exists: {bucket_name}")
        except Exception as e:
            print(f"  Error: {e}")

def main():
    print("=" * 60)
    print("Artist Store — AWS Infrastructure Setup (DynamoDB)")
    print("=" * 60)

    dynamodb = boto3.client('dynamodb', region_name=AWS_REGION)
    s3 = boto3.client('s3', region_name=AWS_REGION)

    create_dynamodb_table(dynamodb)
    create_s3_buckets(s3)

    print("\n" + "=" * 60)
    print("Infrastructure Summary")
    print("=" * 60)
    print(f"  DynamoDB Table: {PROJECT_NAME}")
    print(f"    pk (partition): ARTIST | ARTWORK | SALE | ADMIN")
    print(f"    sk (sort): email | id | id | username")
    print(f"    GSI1: gsi1pk/gsi1sk for query patterns")
    print(f"  S3 Frontend: {PROJECT_NAME}-frontend (static website)")
    print(f"  S3 Assets: {PROJECT_NAME}-assets (private)")
    print(f"\n  Free tier: 25GB, 25 RCU, 25 WCU")

if __name__ == "__main__":
    main()
