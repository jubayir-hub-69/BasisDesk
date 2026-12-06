import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  serverExternalPackages: ['@libsql/client', 'ioredis', '@solana/web3.js'],
};

export default nextConfig;
