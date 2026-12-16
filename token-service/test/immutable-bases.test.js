const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');

const digestPattern = /@sha256:[a-f0-9]{64}/;

test('all gateway and issuer container bases are pinned by digest', () => {
	const dockerfiles = [
		resolve(__dirname, '../Dockerfile'),
		resolve(__dirname, '../../authorization-service/Dockerfile')
	];

	for (const dockerfile of dockerfiles) {
		const fromLines = readFileSync(dockerfile, 'utf8')
			.split('\n')
			.filter((line) => line.startsWith('FROM '));

		assert.ok(fromLines.length > 0, `${dockerfile} has no FROM line`);
		assert.equal(
			fromLines.every(
				(line) => line.startsWith('FROM scratch') || digestPattern.test(line)
			),
			true,
			`${dockerfile} contains an unpinned container base`
		);
	}
});

test('authorization service build uses the fixed Go and gRPC security floors', () => {
	const dockerfile = readFileSync(
		resolve(__dirname, '../../authorization-service/Dockerfile'),
		'utf8'
	);

	// The authorization service image gate rejects Go 1.26.11 (CVE-2026-97044 and four more).
	assert.match(
		dockerfile,
		/golang:1\.26\.12-alpine@sha256:d34389256c71ba781b9caf896befc399bc5327885fe91de8d3edf449a6c04b2c/
	);
	// 1.83.2, not 1.83.1: the latter fixes CVE-2026-84304 and leaves
	// CVE-2026-84445 open.
	assert.match(
		dockerfile,
		/go mod edit -require=google\.golang\.org\/grpc@v1\.83\.2/
	);
	// CVE-2026-56854, SSH authentication bypass. Arrives transitively, so the
	// override is the only thing holding the floor.
	assert.match(
		dockerfile,
		/go mod edit -require=golang\.org\/x\/crypto@v0\.55\.0/
	);
	// CVE-2026-78669, HTTP/2 SETTINGS flood DoS, plus CVE-2026-97044 and
	// CVE-2026-97047 (0.64.0). The toolchain fixes the stdlib copy only; the
	// x/net module keeps its own vulnerable copy.
	assert.match(
		dockerfile,
		/go mod edit -require=golang\.org\/x\/net@v0\.64\.0/
	);
	// CVE-2026-63209. Transitive through the gRPC and Matrix client stacks, so
	// the override is the only thing holding the floor.
	assert.match(
		dockerfile,
		/go mod edit -require=github\.com\/klauspost\/compress@v1\.20\.2/
	);
});

test('gateway and authorization images declare verifiable numeric non-root users', () => {
	const gatewayDockerfile = readFileSync(
		resolve(__dirname, '../Dockerfile'),
		'utf8'
	);
	const authorizationDockerfile = readFileSync(
		resolve(__dirname, '../../authorization-service/Dockerfile'),
		'utf8'
	);

	assert.match(gatewayDockerfile, /^USER 1000:1000$/m);
	assert.match(authorizationDockerfile, /^USER 65532:65532$/m);
});

test('both image publishers attest the digest returned by the image gate', () => {
	const action = './.github/actions/docker-build-push';

	// The release scans both images in separate calls before publishing either (#82).
	for (const [path, calls] of [['ci-main.yml', 2], ['release-image.yml', 4]]) {
		const workflow = readFileSync(resolve(__dirname, '../../.github/workflows', path), 'utf8');

		assert.equal(workflow.split(`uses: ${action}`).length - 1, calls, path);
		assert.equal((workflow.match(/push_to_ghcr: true/g) ?? []).length, 2, path);
		assert.doesNotMatch(workflow, /docker\/build-push-action@/, path);

		for (const image of ['policy_image', 'issuer_image']) {
			assert.match(workflow, new RegExp(`id: ${image}\\b`), path);
			assert.ok(workflow.includes('subject-digest: ${{ steps.' + image + '.outputs.digest }}'), path);
		}

		assert.match(workflow, /id-token: write/);
		assert.match(workflow, /attestations: write/);
		assert.match(workflow, /actions\/attest@f7c74d28b9d84cb8768d0b8ca14a4bac6ef463e6/);
	}
});

test('the image gate builds one multi-platform archive before any publication', () => {
	const action = readFileSync(
		resolve(__dirname, '../../.github/actions/docker-build-push/action.yml'),
		'utf8'
	);

	assert.equal((action.match(/uses: docker\/build-push-action@/g) ?? []).length, 1);
	assert.match(action, /linux\/amd64,linux\/arm64/);
	assert.match(action, /push: false/);
	assert.match(action, /type=oci,dest=/);
	assert.match(action, /provenance: mode=max/);
	assert.match(action, /sbom: true/);
	assert.ok(action.includes('steps.publish.outputs.digest'));

	const scan = action.indexOf('scan-image-archive.sh');
	const publish = action.indexOf('publish-image-archive.sh');
	assert.ok(scan >= 0 && publish > scan, 'scan must precede publishing the archive');
});

test('a release scans both images before it publishes either one', () => {
	const workflow = readFileSync(
		resolve(__dirname, '../../.github/workflows/release-image.yml'),
		'utf8'
	);
	const firstPublish = workflow.indexOf('push_to_ghcr: true');
	const scans = ['id: policy_scan', 'id: issuer_scan'].map((id) => workflow.indexOf(id));

	assert.ok(firstPublish > 0);
	for (const scan of scans) {
		assert.ok(scan >= 0 && scan < firstPublish, 'both scans must precede the first publication');
	}
	assert.equal((workflow.match(/push_to_ghcr: false/g) ?? []).length, 2);
	assert.equal((workflow.match(/publish_only: true/g) ?? []).length, 2);
	for (const [scan, image] of [['policy_scan', 'policy_image'], ['issuer_scan', 'issuer_image']]) {
		const step = workflow.slice(workflow.indexOf(`id: ${image}`));
		assert.ok(step.includes('scanned_digest: ${{ steps.' + scan + '.outputs.scanned_digest }}'), image);
		assert.ok(step.includes('archive_sha256: ${{ steps.' + scan + '.outputs.archive_sha256 }}'), image);
	}
	// Both release tags are checked before the first push, so neither image is pushed when one exists.
	const gatewayPublish = workflow.slice(firstPublish, workflow.indexOf('id: issuer_image'));
	assert.match(gatewayPublish, /immutable_tags: \|\s+\$\{\{ env\.POLICY_GATEWAY_IMAGE \}\}\s+\$\{\{ env\.AUTHORIZATION_SERVICE_IMAGE \}\}/);
});

test('publish-only calls skip the build and scan and publish the scanned archive', () => {
	const action = readFileSync(
		resolve(__dirname, '../../.github/actions/docker-build-push/action.yml'),
		'utf8'
	);
	const guard = "if: ${{ inputs.publish_only != 'true' }}";
	for (const id of ['id: build', 'id: scan', 'id: meta']) {
		const step = action.slice(action.lastIndexOf('- name:', action.indexOf(id)));
		assert.ok(step.slice(0, step.indexOf('\n  - name:', 1)).includes(guard), id);
	}
	assert.ok(action.includes("inputs.publish_only == 'true' && inputs.scanned_digest || steps.build.outputs.digest"));
	assert.ok(action.includes("inputs.publish_only == 'true' && inputs.archive_sha256 || steps.scan.outputs.archive_sha256"));
	assert.ok(action.includes('value: ${{ steps.build.outputs.digest }}'));
	assert.ok(action.includes('value: ${{ steps.scan.outputs.archive_sha256 }}'));
});

test('pull requests validate both images without registry writes', () => {
	const workflow = readFileSync(
		resolve(__dirname, '../../.github/workflows/ci-pull-request.yml'),
		'utf8'
	);

	assert.equal((workflow.match(/push_to_ghcr: false/g) ?? []).length, 2);
	assert.doesNotMatch(workflow, /push_to_ghcr: true|packages: write|load: true/);
	assert.match(workflow, /context_dir: token-service/);
	assert.match(workflow, /context_dir: authorization-service/);
});
