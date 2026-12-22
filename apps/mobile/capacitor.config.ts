import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.brainiac.mobile',
  appName: 'Brainiac',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  plugins: {
    LocalNotifications: {
      smallIcon: 'ic_stat_brainiac',
      iconColor: '#FD5F8E',
    },
    StatusBar: {
      overlaysWebView: false,
    },
  },
};

export default config;
