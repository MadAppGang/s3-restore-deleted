#!/usr/bin/env bun
import React, { useState, useEffect } from 'react';
import { render, Box, Text, useInput, useApp } from 'ink';
import Spinner from 'ink-spinner';
import SelectInput from 'ink-select-input';
import {
	S3Client,
	ListBucketsCommand,
	ListObjectVersionsCommand,
	DeleteObjectCommand,
	type Bucket,
	type ObjectVersion,
	type DeleteMarkerEntry,
} from '@aws-sdk/client-s3';
import { STSClient, GetCallerIdentityCommand } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { homedir } from 'os';
import { join } from 'path';

// Read AWS profiles from ~/.aws/config file (for SSO)
const readAwsProfiles = async (): Promise<string[]> => {
	try {
		const configPath = join(homedir(), '.aws', 'config');
		const file = Bun.file(configPath);
		const content = await file.text();

		const profiles: string[] = [];
		const lines = content.split('\n');

		for (const line of lines) {
			// Match [default] format
			const defaultMatch = line.match(/^\[default\]$/);
			if (defaultMatch) {
				profiles.push('default');
				continue;
			}

			// Match [profile name] format (SSO profiles)
			const profileMatch = line.match(/^\[profile\s+([^\]]+)\]$/);
			if (profileMatch) {
				profiles.push(profileMatch[1]);
			}
		}

		return profiles.length > 0 ? profiles : ['default'];
	} catch (error) {
		// If file doesn't exist, return default
		return ['default'];
	}
};

// Extract account ID from AWS config file if available (SSO profiles have sso_account_id)
const getAccountIdFromConfig = async (profile: string): Promise<string | null> => {
	try {
		const configPath = join(homedir(), '.aws', 'config');
		const file = Bun.file(configPath);
		const content = await file.text();

		const lines = content.split('\n');
		let inTargetProfile = false;
		let profileHeader = profile === 'default' ? '[default]' : `[profile ${profile}]`;

		for (const line of lines) {
			// Check if we're entering the target profile section
			if (line.trim() === profileHeader) {
				inTargetProfile = true;
				continue;
			}

			// Check if we've entered a different profile section
			if (inTargetProfile && line.match(/^\[/)) {
				break;
			}

			// Look for sso_account_id in the target profile
			if (inTargetProfile) {
				const accountMatch = line.match(/^sso_account_id\s*=\s*(.+)$/);
				if (accountMatch) {
					return accountMatch[1].trim();
				}
			}
		}

		return null;
	} catch (error) {
		return null;
	}
};

// Extract region from AWS config file (SSO profiles have region)
const getRegionFromConfig = async (profile: string): Promise<string> => {
	try {
		const configPath = join(homedir(), '.aws', 'config');
		const file = Bun.file(configPath);
		const content = await file.text();

		const lines = content.split('\n');
		let inTargetProfile = false;
		let profileHeader = profile === 'default' ? '[default]' : `[profile ${profile}]`;

		for (const line of lines) {
			// Check if we're entering the target profile section
			if (line.trim() === profileHeader) {
				inTargetProfile = true;
				continue;
			}

			// Check if we've entered a different profile section
			if (inTargetProfile && line.match(/^\[/)) {
				break;
			}

			// Look for region in the target profile
			if (inTargetProfile) {
				const regionMatch = line.match(/^region\s*=\s*(.+)$/);
				if (regionMatch) {
					return regionMatch[1].trim();
				}
			}
		}

		// Default to us-east-1 if not found
		return 'us-east-1';
	} catch (error) {
		// Default to us-east-1 if error
		return 'us-east-1';
	}
};

// Simple table component
const SimpleTable: React.FC<{ data: Record<string, string>[] }> = ({ data }) => {
	if (data.length === 0) return null;

	const headers = Object.keys(data[0]);
	const colWidths = headers.map((header) => {
		const maxContentWidth = Math.max(
			...data.map((row) => row[header]?.length || 0)
		);
		return Math.max(header.length, maxContentWidth);
	});

	const renderRow = (row: Record<string, string>) => (
		<Text>
			{headers
				.map((header, i) => (row[header] || '').padEnd(colWidths[i]))
				.join('  ')}
		</Text>
	);

	return (
		<Box flexDirection="column">
			<Text bold color="cyan">
				{headers.map((header, i) => header.padEnd(colWidths[i])).join('  ')}
			</Text>
			<Text dimColor>{headers.map((_, i) => '─'.repeat(colWidths[i])).join('  ')}</Text>
			{data.map((row, i) => (
				<Box key={i}>{renderRow(row)}</Box>
			))}
		</Box>
	);
};

type Step =
	| 'loading-profiles'
	| 'select-profile'
	| 'getting-account-id'
	| 'loading-buckets'
	| 'select-bucket'
	| 'scanning-deleted'
	| 'show-deleted'
	| 'confirm-restore'
	| 'restoring'
	| 'complete'
	| 'error';

interface DeletedFile {
	key: string;
	versionId: string;
	lastModified: Date;
	size: number;
}

interface AppState {
	step: Step;
	profiles: string[];
	awsProfile: string;
	awsAccount: string;
	buckets: Bucket[];
	selectedBucket?: string;
	deletedFiles: DeletedFile[];
	restoredCount: number;
	totalToRestore: number;
	error?: string;
}

const ProfileSelector: React.FC<{
	profiles: string[];
	onSelect: (profile: string) => void;
}> = ({ profiles, onSelect }) => {
	const items = profiles.map((profile) => ({
		label: profile,
		value: profile,
	}));

	return (
		<Box flexDirection="column">
			<Text bold color="cyan">
				AWS S3 Deleted Files Restoration Tool
			</Text>
			<Text bold marginTop={1}>
				Select an AWS Profile:
			</Text>
			<Text dimColor>Use ↑/↓ arrows to navigate, Enter to select</Text>
			<Box marginTop={1}>
				<SelectInput items={items} onSelect={(item) => onSelect(item.value)} />
			</Box>
		</Box>
	);
};

const BucketSelector: React.FC<{
	buckets: Bucket[];
	onSelect: (bucket: string) => void;
}> = ({ buckets, onSelect }) => {
	const items = buckets.map((bucket) => ({
		label: `${bucket.Name} (Created: ${bucket.CreationDate?.toLocaleDateString()})`,
		value: bucket.Name!,
	}));

	return (
		<Box flexDirection="column">
			<Text bold color="cyan" marginBottom={1}>
				Select an S3 Bucket:
			</Text>
			<Text dimColor>Use ↑/↓ arrows to navigate, Enter to select</Text>
			<Box marginTop={1}>
				<SelectInput items={items} onSelect={(item) => onSelect(item.value)} />
			</Box>
		</Box>
	);
};

const DeletedFilesTable: React.FC<{
	files: DeletedFile[];
	onConfirm: (confirm: boolean) => void;
}> = ({ files, onConfirm }) => {
	const [confirmed, setConfirmed] = useState<boolean | null>(null);

	useInput((input) => {
		if (confirmed === null) {
			if (input === 'y' || input === 'Y') {
				setConfirmed(true);
				onConfirm(true);
			} else if (input === 'n' || input === 'N') {
				setConfirmed(false);
				onConfirm(false);
			}
		}
	});

	const totalSize = files.reduce((sum, f) => sum + f.size, 0);
	const formatSize = (bytes: number) => {
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
		if (bytes < 1024 * 1024 * 1024)
			return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
		return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
	};

	const tableData = files.slice(0, 20).map((f) => ({
		File: f.key.length > 50 ? '...' + f.key.slice(-47) : f.key,
		Size: formatSize(f.size),
		'Deleted Date': f.lastModified.toLocaleString(),
	}));

	return (
		<Box flexDirection="column">
			<Text bold color="cyan">
				Found {files.length} deleted file{files.length !== 1 ? 's' : ''}
			</Text>
			<Text dimColor>
				Total size: {formatSize(totalSize)}
			</Text>
			<Box marginTop={1} marginBottom={1}>
				<SimpleTable data={tableData} />
			</Box>
			{files.length > 20 && (
				<Text dimColor>
					... and {files.length - 20} more file{files.length - 20 !== 1 ? 's' : ''}
				</Text>
			)}
			<Box marginTop={1}>
				<Text>
					Do you want to restore all deleted files? (y/n):{' '}
					{confirmed === null ? (
						<Text color="yellow">_</Text>
					) : confirmed ? (
						<Text color="green">yes</Text>
					) : (
						<Text color="red">no</Text>
					)}
				</Text>
			</Box>
		</Box>
	);
};

const RestoreProgress: React.FC<{
	current: number;
	total: number;
}> = ({ current, total }) => {
	const percentage = total > 0 ? Math.round((current / total) * 100) : 0;
	const barLength = 40;
	const filled = Math.round((percentage / 100) * barLength);
	const bar = '█'.repeat(filled) + '░'.repeat(barLength - filled);

	return (
		<Box flexDirection="column">
			<Text bold color="cyan">
				Restoring deleted files...
			</Text>
			<Box marginTop={1}>
				<Text>
					[{bar}] {percentage}%
				</Text>
			</Box>
			<Text>
				{current} / {total} files restored
			</Text>
		</Box>
	);
};

const App: React.FC = () => {
	const { exit } = useApp();
	const [state, setState] = useState<AppState>({
		step: 'loading-profiles',
		profiles: [],
		awsProfile: '',
		awsAccount: '',
		buckets: [],
		deletedFiles: [],
		restoredCount: 0,
		totalToRestore: 0,
	});

	const [s3Client, setS3Client] = useState<S3Client | null>(null);

	// Load AWS profiles on mount
	useEffect(() => {
		if (state.step === 'loading-profiles') {
			(async () => {
				try {
					const profiles = await readAwsProfiles();
					setState((prev) => ({
						...prev,
						profiles,
						step: 'select-profile',
					}));
				} catch (error) {
					setState((prev) => ({
						...prev,
						step: 'error',
						error: `Failed to read AWS profiles: ${error}`,
					}));
				}
			})();
		}
	}, [state.step]);

	// Get account ID and initialize S3 client when profile is selected
	useEffect(() => {
		if (state.step === 'getting-account-id' && state.awsProfile) {
			(async () => {
				try {
					const credentials = fromIni({ profile: state.awsProfile });

					// Get region from config file
					const region = await getRegionFromConfig(state.awsProfile);

					// Try to get account ID from config file first (for SSO profiles)
					let accountId = await getAccountIdFromConfig(state.awsProfile);

					// If not in config, get it using STS GetCallerIdentity
					if (!accountId) {
						const stsClient = new STSClient({ credentials, region });
						const identityCommand = new GetCallerIdentityCommand({});
						const identity = await stsClient.send(identityCommand);
						accountId = identity.Account || 'Unknown';
					}

					// Initialize S3 client with region
					const s3 = new S3Client({ credentials, region });
					setS3Client(s3);

					setState((prev) => ({
						...prev,
						awsAccount: accountId,
						step: 'loading-buckets',
					}));
				} catch (error) {
					setState((prev) => ({
						...prev,
						step: 'error',
						error: `Failed to initialize AWS client or get account ID: ${error}`,
					}));
				}
			})();
		}
	}, [state.step, state.awsProfile]);

	// Load buckets
	useEffect(() => {
		if (state.step === 'loading-buckets' && s3Client) {
			(async () => {
				try {
					const command = new ListBucketsCommand({});
					const response = await s3Client.send(command);
					setState((prev) => ({
						...prev,
						buckets: response.Buckets || [],
						step: 'select-bucket',
					}));
				} catch (error) {
					setState((prev) => ({
						...prev,
						step: 'error',
						error: `Failed to list buckets: ${error}`,
					}));
				}
			})();
		}
	}, [state.step, s3Client]);

	// Scan for deleted files
	useEffect(() => {
		if (state.step === 'scanning-deleted' && s3Client && state.selectedBucket) {
			(async () => {
				try {
					const deletedFiles: DeletedFile[] = [];
					let continuationToken: string | undefined;

					do {
						const command = new ListObjectVersionsCommand({
							Bucket: state.selectedBucket,
							KeyMarker: continuationToken,
						});

						const response = await s3Client.send(command);

						// Find delete markers
						if (response.DeleteMarkers) {
							for (const marker of response.DeleteMarkers) {
								if (marker.IsLatest && marker.Key && marker.VersionId) {
									// Get the previous version to show size info
									const prevVersion = response.Versions?.find(
										(v) => v.Key === marker.Key && !v.IsLatest
									);

									deletedFiles.push({
										key: marker.Key,
										versionId: marker.VersionId,
										lastModified: marker.LastModified || new Date(),
										size: prevVersion?.Size || 0,
									});
								}
							}
						}

						continuationToken = response.NextKeyMarker;
					} while (continuationToken);

					setState((prev) => ({
						...prev,
						deletedFiles,
						totalToRestore: deletedFiles.length,
						step: deletedFiles.length > 0 ? 'show-deleted' : 'complete',
					}));
				} catch (error) {
					setState((prev) => ({
						...prev,
						step: 'error',
						error: `Failed to scan deleted files: ${error}`,
					}));
				}
			})();
		}
	}, [state.step, s3Client, state.selectedBucket]);

	// Restore files
	useEffect(() => {
		if (state.step === 'restoring' && s3Client && state.selectedBucket) {
			(async () => {
				try {
					for (let i = 0; i < state.deletedFiles.length; i++) {
						const file = state.deletedFiles[i];

						// Remove delete marker
						const command = new DeleteObjectCommand({
							Bucket: state.selectedBucket,
							Key: file.key,
							VersionId: file.versionId,
						});

						await s3Client.send(command);

						setState((prev) => ({
							...prev,
							restoredCount: i + 1,
						}));
					}

					setState((prev) => ({
						...prev,
						step: 'complete',
					}));
				} catch (error) {
					setState((prev) => ({
						...prev,
						step: 'error',
						error: `Failed to restore files: ${error}`,
					}));
				}
			})();
		}
	}, [state.step, s3Client, state.selectedBucket]);

	const handleProfileSelect = (profile: string) => {
		setState((prev) => ({ ...prev, awsProfile: profile, step: 'getting-account-id' }));
	};

	const handleBucketSelect = (bucket: string) => {
		setState((prev) => ({
			...prev,
			selectedBucket: bucket,
			step: 'scanning-deleted',
		}));
	};

	const handleConfirm = (confirm: boolean) => {
		if (confirm) {
			setState((prev) => ({ ...prev, step: 'restoring' }));
		} else {
			exit();
		}
	};

	// Render based on step
	switch (state.step) {
		case 'loading-profiles':
			return (
				<Box>
					<Text color="green">
						<Spinner type="dots" />
					</Text>
					<Text> Loading AWS profiles...</Text>
				</Box>
			);

		case 'select-profile':
			return <ProfileSelector profiles={state.profiles} onSelect={handleProfileSelect} />;

		case 'getting-account-id':
			return (
				<Box flexDirection="column">
					<Text>
						<Text color="green">✓</Text> AWS Profile: <Text bold>{state.awsProfile}</Text>
					</Text>
					<Box marginTop={1}>
						<Text color="green">
							<Spinner type="dots" />
						</Text>
						<Text> Getting account information...</Text>
					</Box>
				</Box>
			);

		case 'loading-buckets':
			return (
				<Box flexDirection="column">
					<Text>
						<Text color="green">✓</Text> AWS Profile: <Text bold>{state.awsProfile}</Text>
					</Text>
					<Text>
						<Text color="green">✓</Text> Account ID: <Text bold>{state.awsAccount}</Text>
					</Text>
					<Box marginTop={1}>
						<Text color="green">
							<Spinner type="dots" />
						</Text>
						<Text> Loading S3 buckets...</Text>
					</Box>
				</Box>
			);

		case 'select-bucket':
			return <BucketSelector buckets={state.buckets} onSelect={handleBucketSelect} />;

		case 'scanning-deleted':
			return (
				<Box>
					<Text color="green">
						<Spinner type="dots" />
					</Text>
					<Text> Scanning for deleted files in {state.selectedBucket}...</Text>
				</Box>
			);

		case 'show-deleted':
			return <DeletedFilesTable files={state.deletedFiles} onConfirm={handleConfirm} />;

		case 'restoring':
			return (
				<RestoreProgress
					current={state.restoredCount}
					total={state.totalToRestore}
				/>
			);

		case 'complete':
			if (state.deletedFiles.length === 0) {
				return (
					<Box flexDirection="column">
						<Text>
							<Text color="green">✓</Text> No deleted files found in {state.selectedBucket}
						</Text>
						<Text dimColor>The bucket is clean!</Text>
					</Box>
				);
			}
			return (
				<Box flexDirection="column">
					<Text>
						<Text color="green">✓</Text> Successfully restored {state.restoredCount} file
						{state.restoredCount !== 1 ? 's' : ''} in {state.selectedBucket}
					</Text>
				</Box>
			);

		case 'error':
			return (
				<Box flexDirection="column">
					<Text color="red" bold>
						Error:
					</Text>
					<Text color="red">{state.error}</Text>
				</Box>
			);

		default:
			return <Text>Unknown state</Text>;
	}
};

// Render the app
render(<App />);
