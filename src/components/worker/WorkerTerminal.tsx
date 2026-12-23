import React, { useState } from 'react';
import { Shift, User } from '../../types';
import { GuidedCounterWorkspace } from './GuidedCounterWorkspace';
import { StartScreen } from './StartScreen';

interface WorkerTerminalProps {
  currentUser: User;
  activeTab: string;
  setActiveTab: (tab: string) => void;
}

export const WorkerTerminal: React.FC<WorkerTerminalProps> = ({
  currentUser,
  activeTab,
  setActiveTab,
}) => {
  const [openWizardOnEnter, setOpenWizardOnEnter] = useState(false);
  const [isSettingUpShift, setIsSettingUpShift] = useState(false);
  const [justClosedShift, setJustClosedShift] = useState<Shift | null>(null);

  if (activeTab === 'start') {
    return (
      <StartScreen
        currentUser={currentUser}
        justClosedShift={justClosedShift}
        onDismissSubmitted={() => setJustClosedShift(null)}
        onStartShift={() => {
          setJustClosedShift(null);
          setOpenWizardOnEnter(false);
          setIsSettingUpShift(true);
          setActiveTab('counter');
        }}
        onGoToCounter={() => {
          setOpenWizardOnEnter(false);
          setIsSettingUpShift(false);
          setActiveTab('counter');
        }}
        onGoToEndShift={() => {
          setOpenWizardOnEnter(true);
          setIsSettingUpShift(false);
          setActiveTab('counter');
        }}
      />
    );
  }

  return (
    <GuidedCounterWorkspace
      currentUser={currentUser}
      initialOpenWizard={openWizardOnEnter}
      isSettingUpShift={isSettingUpShift}
      onRequestStartShift={() => {
        setJustClosedShift(null);
        setIsSettingUpShift(true);
      }}
      onCancelSetup={() => {
        setIsSettingUpShift(false);
        setActiveTab('start');
      }}
      onShiftStarted={() => {
        setIsSettingUpShift(false);
        setJustClosedShift(null);
      }}
      onShiftSubmitted={(closedShift) => {
        setIsSettingUpShift(false);
        setOpenWizardOnEnter(false);
        setJustClosedShift(closedShift);
        setActiveTab('start');
      }}
      onShiftDiscarded={() => {
        setIsSettingUpShift(false);
        setOpenWizardOnEnter(false);
        setActiveTab('start');
      }}
    />
  );
};
