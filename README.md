Aria — Private AI Companion

Your AI companion. Your conversations. Your memories. Your device.

Aria is a privacy-focused AI companion designed to bring natural voice conversations, interactive chat, and lifelike visual experiences together in one installable application.

Talk to Aria, chat naturally, watch her respond through an expressive portrait or a custom 3D character, and build a persistent companion experience with memories stored on your own device.

✨ Features
Natural AI Conversations — Talk and chat with Aria through an intuitive conversational interface.
Voice Interaction — Experience a more personal, hands-free way to interact.
Lifelike Visual Experience — See Aria respond through a visual portrait.
Custom 3D Avatars — Bring your own 3D VRM character into the experience.
Persistent Memories — Keep saved memories locally on your device to create continuity between conversations.
Installable App — Designed as a Progressive Web App (PWA), making it possible to install Aria on compatible devices.
Mobile-Friendly — Built with phone-first accessibility and usability in mind.
Privacy-Focused — Your companion experience is designed around local memory storage and personal control.
🖥️ Technology

Aria is built using a modern web application stack:

Technology	Purpose
React	User interface
TypeScript	Application logic and type safety
Vite	Development and production builds
Google Gemini API	AI conversation capabilities
Three.js	3D rendering
Three-VRM	VRM avatar support
Express	Server functionality
Tailwind CSS	Styling
Vite PWA	Progressive Web App support
Bun	Package management and development
🚀 Getting Started
Prerequisites

You'll need:

Bun installed
A Google AI Studio API key
A modern web browser
Installation

Clone the repository:

bash
git clone https://github.com/jdhrrs/aria-private-companion.git


Navigate into the project:

bash
cd aria-private-companion


Install dependencies:

bash
bun install

Configuration

Create your environment configuration using the provided example:

bash
cp .env.example .env


Add your Gemini API key:

env
GEMINI_API_KEY=YOUR_GEMINI_API_KEY


If deploying outside Google AI Studio, configure the application URL as appropriate:

env
APP_URL=http://localhost:3000


Keep your API key private. Never commit your .env file or expose API credentials in client-side code.

Run Locally

Start the development server:

bash
bun run dev

Production Build

Create a production build:

bash
bun run build


Preview the production build:

bash
bun run preview

📱 Installing Aria

Aria is designed to work as an installable web application.

On compatible devices:

Open the deployed application in your browser.
Use your browser's Add to Home Screen or Install App option.
Launch Aria from your home screen.
Start chatting or talking with your companion.

Installation availability depends on the browser and device.

🔐 Privacy & Data

Privacy is a central design goal of Aria.

Saved companion memories are intended to remain on your device.
API credentials should be kept out of the frontend.
AI conversations require communication with the configured AI provider.
Local memory storage and cloud-based AI processing are separate parts of the experience.

Important: Local memory storage does not mean all application data or AI conversations remain exclusively on your device. Requests sent to an external AI provider are subject to that provider's data handling policies.

🎭 Customization

Aria is designed to support a personalized companion experience.

Potential customization areas include:

Companion appearance and visual presentation.
Custom VRM character models.
Voice and conversational preferences.
Persistent companion memories.
Personal interaction preferences.
🛠️ Development

Useful commands:

Command	Description
bun install	Install dependencies
bun run dev	Start development server
bun run build	Build for production
bun run preview	Preview production build
bun run lint	Run TypeScript checks
🗺️ Project Vision

The goal of Aria is to make AI companionship feel more personal, natural, and private.

Rather than treating AI as just another chatbot, Aria brings together conversation, voice, visual identity, and persistent memory to create a more continuous experience.

The long-term vision is a companion that feels familiar, remembers what matters, and gives users greater control over their personal AI experience.

🤝 Contributing

Contributions, suggestions, and bug reports are welcome!

Fork the repository.
Create a feature branch.
Make your changes.
Submit a pull request.

For bugs or feature suggestions, please open an issue in the repository.

📄 License

No license information is currently specified. All rights are reserved by default unless the repository owner adds an open-source license.

Aria — A little more personal. A little more private.

GitHub Repository
