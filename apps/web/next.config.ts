import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@twiggy/config', '@twiggy/contracts'],
};

export default nextConfig;
