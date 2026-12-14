module.exports = {
  apps: [
    {
      name: 'secureship-backend',
      cwd: __dirname,
      script: './dist/script.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      restart_delay: 5000,
      kill_timeout: 10000,
      max_restarts: 10,
      env: {
        NODE_ENV: 'production',
        PORT: '3980',
        ENABLE_WORKERS: 'true',
        ENABLE_WHATSAPP_WEB: 'true'
      }
    }
  ]
};
