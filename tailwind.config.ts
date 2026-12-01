import { type Config } from "tailwindcss";
import { fontFamily } from "tailwindcss/defaultTheme";

export default {
	darkMode: ["class"],
	content: ["./src/**/*.{ts,tsx}"],
	theme: {
		// Replaces Tailwind's scale so off-scale radii (2xl, 3xl) don't exist. See DESIGN.md.
		borderRadius: {
			none: '0',
			xs: 'var(--radius-xs)',
			sm: 'var(--radius-sm)',
			DEFAULT: 'var(--radius-xs)',
			md: 'var(--radius-md)',
			lg: 'var(--radius-lg)',
			xl: 'var(--radius-xl)',
			full: '9999px'
		},
		extend: {
			fontFamily: {
				sans: [
					'var(--font-inter)',
					...fontFamily.sans
				],
				lora: [
					'var(--font-lora)',
					...fontFamily.serif
				],
				serif: [
					'var(--font-noto-serif)',
					...fontFamily.serif
				]
			},
			keyframes: {
				'toast-in': {
					from: { opacity: '0', transform: 'translateY(6px) scale(0.95)' },
					to: { opacity: '1', transform: 'translateY(0) scale(1)' },
				},
				'toast-out': {
					from: { opacity: '1', transform: 'translateY(0) scale(1)' },
					to: { opacity: '0', transform: 'translateY(6px) scale(0.95)' },
				},
			},
			animation: {
				'toast-in': 'toast-in 180ms cubic-bezier(0.22, 1, 0.36, 1) both',
				'toast-out': 'toast-out 180ms cubic-bezier(0.22, 1, 0.36, 1) both',
			},
			colors: {
				background: 'hsl(var(--background))',
				foreground: 'hsl(var(--foreground))',
				card: {
					DEFAULT: 'hsl(var(--card))',
					foreground: 'hsl(var(--card-foreground))'
				},
				popover: {
					DEFAULT: 'hsl(var(--popover))',
					foreground: 'hsl(var(--popover-foreground))'
				},
				primary: {
					DEFAULT: 'hsl(var(--primary))',
					foreground: 'hsl(var(--primary-foreground))'
				},
				secondary: {
					DEFAULT: 'hsl(var(--secondary))',
					foreground: 'hsl(var(--secondary-foreground))'
				},
				muted: {
					DEFAULT: 'hsl(var(--muted))',
					foreground: 'hsl(var(--muted-foreground))'
				},
				accent: {
					DEFAULT: 'hsl(var(--accent))',
					foreground: 'hsl(var(--accent-foreground))'
				},
				destructive: {
					DEFAULT: 'hsl(var(--destructive))',
					foreground: 'hsl(var(--destructive-foreground))'
				},
				border: 'hsl(var(--border))',
				input: 'hsl(var(--input))',
				ring: 'hsl(var(--ring))',
				chart: {
					'1': 'hsl(var(--chart-1))',
					'2': 'hsl(var(--chart-2))',
					'3': 'hsl(var(--chart-3))',
					'4': 'hsl(var(--chart-4))',
					'5': 'hsl(var(--chart-5))'
				},
				sidebar: {
					DEFAULT: 'hsl(var(--sidebar-background))',
					foreground: 'hsl(var(--sidebar-foreground))',
					primary: 'hsl(var(--sidebar-primary))',
					'primary-foreground': 'hsl(var(--sidebar-primary-foreground))',
					accent: 'hsl(var(--sidebar-accent))',
					'accent-foreground': 'hsl(var(--sidebar-accent-foreground))',
					border: 'hsl(var(--sidebar-border))',
					ring: 'hsl(var(--sidebar-ring))'
				}
			}
		}
	},
	plugins: [require("tailwindcss-animate")],
} satisfies Config;
