// Test stub for the launch-time prune hook: sleeps 8s, proving the hook does not wait for it.
setTimeout(() => process.exit(0), 8000);