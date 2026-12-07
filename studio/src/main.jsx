import '@xyflow/react/dist/style.css';
import './studio.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.jsx';
import { StudioProvider } from './store.jsx';
import { UiProvider } from './ui.jsx';

createRoot(document.getElementById('root')).render(
    <StudioProvider>
        <UiProvider>
            <App />
        </UiProvider>
    </StudioProvider>
);
