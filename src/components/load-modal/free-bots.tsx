import React from 'react';
import { observer } from 'mobx-react-lite';
import { FREE_BOTS } from '@/constants/free-bots';
import { DBOT_TABS } from '@/constants/bot-contents';
import { useStore } from '@/hooks/useStore';
import './free-bots.scss';

const FreeBots = observer(() => {
    const { load_modal, blockly_store, dashboard } = useStore();

    const { setSelectedStrategyId } = load_modal;
    const { setLoading } = blockly_store;

    const loadFreeBot = async (bot: any) => {
        console.log('FREE BOT SELECTED', bot);

        setSelectedStrategyId(bot.id);
        setLoading(true);

        try {
            if (bot.xml) {
                const xmlDom = window.Blockly.utils.xml.textToDom(bot.xml);

                window.Blockly.Xml.clearWorkspaceAndLoadFromXml(
                    xmlDom,
                    window.Blockly.derivWorkspace
                );

                dashboard.setActiveTab(DBOT_TABS.BOT_BUILDER);
            } else {
                console.warn('FREE BOT XML EMPTY', bot.id);
            }
        } catch (error) {
            console.error('FREE BOT LOAD ERROR', error);
        }

        setLoading(false);
    };

    return (
        <div className="free-bots">
            <div className="free-bots-header">
                <div className="free-bots-heading">
                    <span className="free-bots-eyebrow">MONEHUNT STRATEGY COLLECTION</span>
                    <h2>Premium Free Bots</h2>
                    <p>
                        Choose your trading robot and load its ready-made strategy
                        directly into Bot Builder.
                    </p>
                </div>

                <div className="free-bots-count">
                    <strong>{FREE_BOTS.length}</strong>
                    <span>FREE ROBOTS</span>
                </div>
            </div>

            <div className="free-bots-grid">
                {FREE_BOTS.map(bot => (
                    <div
                        key={bot.id}
                        className={`free-bot-card ${bot.className}`}
                    >
                        <div className="free-bot-top">
                            <span className="bot-status">FREE ACCESS</span>
                            <span className="bot-tag">{bot.tag}</span>
                        </div>

                        <div className="free-bot-artwork">
                            <div className="robot-image-glow" />
                            <img
                                src={bot.image}
                                alt={`${bot.name} trading robot`}
                                loading="lazy"
                            />
                        </div>

                        <div className="free-bot-information">
                            <span className="bot-identity">MONEHUNT AI ROBOT</span>
                            <h3>{bot.name}</h3>
                            <p>{bot.description}</p>
                        </div>

                        <button
                            className="free-bot-load-button"
                            onClick={() => loadFreeBot(bot)}
                        >
                            <span>Load Strategy</span>
                            <span className="load-arrow" aria-hidden="true">→</span>
                        </button>
                    </div>
                ))}
            </div>
        </div>
    );
});

export default FreeBots;
