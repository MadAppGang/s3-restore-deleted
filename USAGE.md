# AWS S3 Deleted Files Restoration Tool

An interactive TUI (Text User Interface) for finding and restoring deleted files in versioned S3 buckets.

**✨ Supports AWS SSO** - Works seamlessly with AWS SSO profiles!

## Quick Start

```bash
# 1. Login to AWS SSO
aws sso login --profile your-profile-name

# 2. Run the restoration tool
bun run restore

# 3. Follow the interactive prompts to restore files
```

## Prerequisites

1. **AWS SSO Login**: You must be logged in via AWS SSO before running the tool
   ```bash
   aws sso login --profile your-profile-name
   ```
2. **AWS Config**: Make sure you have AWS profiles configured in `~/.aws/config`
3. **S3 Bucket Versioning**: The target bucket must have versioning enabled

## Installation

Dependencies are already installed. If you need to reinstall:

```bash
bun install
```

## Usage

Run the restoration tool:

```bash
bun run restore
```

Or run directly:

```bash
bun restore-deleted-files.tsx
```

Or make it executable and run:

```bash
./restore-deleted-files.tsx
```

## How It Works

The tool will guide you through the following steps:

1. **Profile Loading**: Automatically reads AWS profiles from `~/.aws/config` (SSO compatible)
2. **AWS Profile Selection**: Choose from available AWS profiles using arrow keys
3. **Account Identification**: Retrieves account ID from config or via STS GetCallerIdentity
4. **Bucket Selection**: Select an S3 bucket from the list using arrow keys
5. **Scanning**: The tool scans for files with delete markers (deleted files)
6. **Review**: View a table of deleted files with:
   - File name
   - Size
   - Deletion date
7. **Dry Run Summary**: See total count and size of files to restore
8. **Confirmation**: Confirm (y/n) whether to restore
9. **Restoration**: If confirmed, delete markers are removed to restore files

## Features

- ✨ **Interactive TUI** built with ink (React for terminal)
- 🔐 **AWS SSO Support** - Works with AWS SSO profiles from `~/.aws/config`
- 🔐 **Automatic profile detection** - Reads all profiles including SSO profiles
- 🆔 **Smart account ID detection** - Extracts from config or via STS
- 📊 **Visual table** showing deleted files
- 🔄 **Progress bar** during restoration
- ⚡ **Pagination support** for large buckets
- 🛡️ **Dry run preview** before making changes
- 🎨 **Colored output** for better readability

## How Restoration Works

When a file is deleted in a versioned S3 bucket, AWS adds a "delete marker" as the latest version. To restore the file, the tool:

1. Finds all objects with delete markers as the latest version
2. Deletes the delete marker (not the file itself)
3. This makes the previous version become the current version again

## Keyboard Controls

- **Arrow keys** (↑/↓): Navigate bucket list
- **Enter**: Confirm selection or input
- **y/n**: Confirm or cancel restoration
- **Ctrl+C**: Exit at any time

## Error Handling

- If no deleted files are found, the tool will notify you and exit
- AWS errors (permissions, invalid credentials) are displayed clearly
- Each restoration operation is logged for tracking

## Security Notes

- This tool uses AWS SSO credentials from your local `~/.aws/config` file
- Assumes you've already logged in via `aws sso login`
- No credentials are stored or transmitted outside your machine
- Uses AWS SDK's `fromIni()` which automatically handles SSO token refresh
- The tool requires the following IAM permissions:
  - `sts:GetCallerIdentity` - To fetch your AWS account ID (if not in config)
  - `s3:ListAllMyBuckets` - To list all S3 buckets
  - `s3:ListBucket` - To list objects in a bucket
  - `s3:ListBucketVersions` - To list object versions and delete markers
  - `s3:DeleteObject` - To remove delete markers (restore files)

## Example Session

```
⠋ Loading AWS profiles...

AWS S3 Deleted Files Restoration Tool
Select an AWS Profile:
Use ↑/↓ arrows to navigate, Enter to select
  default
> production
  development

✓ AWS Profile: production
⠋ Getting account information...

✓ AWS Profile: production
✓ Account ID: 123456789012
⠋ Loading S3 buckets...

Select an S3 Bucket:
Use ↑/↓ arrows to navigate, Enter to select
  my-app-uploads (Created: 1/15/2024)
> my-documents (Created: 3/22/2024)
  backups-bucket (Created: 5/10/2024)

⠋ Scanning for deleted files in my-documents...

Found 42 deleted files
Total size: 156.73 MB

File                                              Size       Deleted Date
────────────────────────────────────────────────  ─────────  ─────────────────────
documents/report-2024.pdf                         2.45 MB    1/15/2024, 10:30:00 AM
images/logo.png                                   145.32 KB  1/16/2024, 2:15:00 PM
...

Do you want to restore all deleted files? (y/n): y

Restoring deleted files...
[████████████████████████████████████████] 100%
42 / 42 files restored

✓ Successfully restored 42 files in my-documents
```

## Troubleshooting

### "Cannot find AWS credentials" or "Token has expired"
- Ensure you've logged in via AWS SSO first:
  ```bash
  aws sso login --profile your-profile-name
  ```
- Verify your `~/.aws/config` file exists and has profile definitions
- Check your SSO session hasn't expired (run `aws sso login` again)

### "Access Denied" errors
- Verify your SSO role has the required S3 permissions
- Check bucket policies allow your account to access it
- Ensure you're using the correct AWS profile with appropriate permissions

### "No profiles found"
- Ensure your `~/.aws/config` file exists
- Verify profiles are configured in the correct format:
  ```
  [profile production]
  sso_session = my-sso
  sso_account_id = 123456789012
  sso_role_name = AdministratorAccess
  region = us-east-1
  ```

### "No deleted files found"
- The bucket may not have versioning enabled
- There may be no deleted files in the bucket
- Check you're looking at the correct bucket
