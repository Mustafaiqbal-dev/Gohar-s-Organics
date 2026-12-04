import React, { useState } from 'react';
import { X, Sparkles, ShoppingBag, ArrowRight, ShieldCheck, RefreshCw } from 'lucide-react';
import { Product } from '../types';

interface RoutineQuizModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
  onAddToCart: (product: Product, quantity: number) => void;
  openCart: () => void;
  onRoutineAdded?: (couponCode: string) => void;
}

export default function RoutineQuizModal({
  isOpen,
  onClose,
  products,
  onAddToCart,
  openCart,
  onRoutineAdded
}: RoutineQuizModalProps) {
  const [step, setStep] = useState(1);
  const [skinType, setSkinType] = useState('');
  const [concern, setConcern] = useState('');
  const [routineComplexity, setRoutineComplexity] = useState('');

  if (!isOpen) return null;

  const activeProducts = products.filter((p) => p.status !== 'draft');

  const findMatchingProduct = (keywords: string[], categoryFallback?: string): Product | undefined => {
    const byKeyword = activeProducts.find((p) => {
      const haystack = `${p.id} ${p.name} ${p.concern || ''} ${p.skinType || ''} ${p.category} ${p.description}`.toLowerCase();
      return keywords.some((kw) => haystack.includes(kw));
    });
    if (byKeyword) return byKeyword;
    if (categoryFallback) {
      return activeProducts.find((p) => p.category.toLowerCase() === categoryFallback.toLowerCase());
    }
    return undefined;
  };

  // Calculate recommendation dynamically from DB products
  const getRecommendation = () => {
    const recommendedProducts: Product[] = [];
    let title = '';
    let description = '';

    const pushUnique = (item?: Product) => {
      if (item && !recommendedProducts.some((p) => p.id === item.id)) {
        recommendedProducts.push(item);
      }
    };

    if (activeProducts.length === 0) {
      return {
        products: [],
        title: 'No Products Available',
        description: 'There are currently no active products in our catalog to recommend.'
      };
    }

    if (concern === 'acne') {
      pushUnique(findMatchingProduct(['acne', 'neem', 'tea tree', 'clarifying', 'breakout'], 'soap'));
      if (routineComplexity === 'ritual') {
        pushUnique(findMatchingProduct(['hydra-glow', 'serum', 'niacinamide', 'glow'], 'serum'));
      }
      title = 'Purifying Clarifying Ritual 🌿';
      description = 'Based on your concern with breakouts and oily skin, we recommend our purifying cleanser to purge pores, paired with gentle hydration to prevent over-drying.';
    } else if (concern === 'glow' || concern === 'all') {
      pushUnique(findMatchingProduct(['hydra-glow', 'glow', 'brightening', 'hyaluronic', 'serum'], 'serum'));
      if (routineComplexity === 'ritual') {
        pushUnique(findMatchingProduct(['acne', 'soap', 'cleanser'], 'soap'));
      }
      title = 'Ultra-Hydra Glow Ritual ✨';
      description = 'To address dullness and target hyperpigmentation, our hydrating brightening serum creates a dynamic moisture shield for radiant glass-skin glow.';
    } else if (concern === 'hair') {
      pushUnique(findMatchingProduct(['hair', 'root', 'rosemary', 'oil'], 'hair'));
      title = 'Root Revival Botanical Therapy 🪵';
      description = 'Hard water and high humidity can strip hair follicles. Botanical oil infusion helps arrest hair fall, stimulate scalp circulation, and support hair density.';
    } else {
      pushUnique(findMatchingProduct(['mini', 'heart', 'portable', 'gift', 'rose'], 'gifts'));
      if (routineComplexity === 'ritual') {
        pushUnique(findMatchingProduct(['soap', 'acne', 'cleanser'], 'soap'));
      }
      title = 'On-The-Go Botanical Protection 💕';
      description = 'Keep your daily hygiene gentle and naturally aromatic with portable botanical cleansers formulated for everyday travel and busy routines.';
    }

    if (recommendedProducts.length === 0) {
      pushUnique(activeProducts[0]);
    }

    return { products: recommendedProducts, title, description };
  };

  const handleAddRoutineToCart = () => {
    const { products: recProducts } = getRecommendation();
    if (recProducts.length === 0) return;

    recProducts.forEach((p) => {
      onAddToCart(p, 1);
    });
    onRoutineAdded?.('WELCOME10');

    onClose();
    setTimeout(() => {
      openCart();
    }, 400);
  };

  const handleResetQuiz = () => {
    setStep(1);
    setSkinType('');
    setConcern('');
    setRoutineComplexity('');
  };

  const recommendation = getRecommendation();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
      <div className="absolute inset-0 cursor-pointer" onClick={onClose} />

      <div className="bg-[#FAF8F5] text-[#2D332D] rounded-3xl overflow-hidden w-full max-w-2xl relative z-10 shadow-2xl animate-scaleUp max-h-[92vh] overflow-y-auto">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 p-2 bg-white/80 hover:bg-white text-neutral-700 hover:text-black rounded-full shadow-md transition-all z-20 cursor-pointer"
          title="Close Quiz"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="bg-[#788F76] text-[#FAF8F5] p-8 text-center space-y-2 relative overflow-hidden">
          <div className="absolute top-0 right-0 w-32 h-32 bg-white/10 rounded-full blur-3xl pointer-events-none" />
          <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-white/10 rounded-full text-xs font-semibold uppercase tracking-wider font-mono">
            <Sparkles className="w-3.5 h-3.5 text-[#FFE6A3]" />
            Gohar's Personal Skincare Finder
          </div>
          <h2 className="font-sans text-2xl font-bold tracking-tight">
            Discover Your Perfect Botanical Routine
          </h2>
          <p className="text-xs text-neutral-200 italic max-w-md mx-auto">
            "Stress kam karegi tabhi skin calm karegi." Answer 3 quick questions to unlock dermatologist-tested organic recommendations.
          </p>
        </div>

        <div className="p-6 md:p-8">
          {step === 1 && (
            <div className="space-y-6 text-left animate-fadeIn">
              <div className="space-y-1">
                <span className="text-xs font-mono uppercase tracking-wider text-[#788F76] font-bold">Step 1 of 3</span>
                <h3 className="font-sans text-lg font-bold text-neutral-800">What is your skin type?</h3>
                <p className="text-xs text-neutral-400">Choose the description that best fits how your skin feels on an average day.</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {[
                  { id: 'oily', title: 'Oily & Shiny', desc: 'Prone to large pores, blackheads, and excess grease throughout the day.' },
                  { id: 'dry', title: 'Dry & Flaky', desc: 'Feels tight, rough, or shows flaky patches, especially after washing.' },
                  { id: 'sensitive', title: 'Sensitive & Red', desc: 'Easily irritated, reacts to new products, or experiences itchy redness.' },
                  { id: 'combo', title: 'Normal / Combination', desc: 'Shiny T-zone (forehead, nose) but comfortable cheeks.' }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => {
                      setSkinType(opt.id);
                      setStep(2);
                    }}
                    className={`p-4 rounded-2xl border text-left transition-all hover:border-[#788F76] hover:bg-[#788F76]/5 cursor-pointer flex flex-col justify-between h-full group ${
                      skinType === opt.id ? 'border-[#788F76] bg-[#788F76]/10' : 'border-neutral-200 bg-white'
                    }`}
                  >
                    <span className="font-bold text-sm text-neutral-800 group-hover:text-[#788F76] transition-colors">{opt.title}</span>
                    <span className="text-xs text-neutral-500 mt-1">{opt.desc}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-6 text-left animate-fadeIn">
              <div className="space-y-1">
                <span className="text-xs font-mono uppercase tracking-wider text-[#788F76] font-bold">Step 2 of 3</span>
                <h3 className="font-sans text-lg font-bold text-neutral-800">What is your primary concern?</h3>
                <p className="text-xs text-neutral-400">Select the target area you want Gohar's Organics to heal and balance.</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {[
                  { id: 'acne', emoji: '🌿', title: 'Active Acne & Breakouts', desc: 'Pores, pimples, inflammation, and healing dark blemish spots.' },
                  { id: 'glow', emoji: '✨', title: 'Dullness & Lack of Glow', desc: 'Uneven skin tone, sun tan, pigmentation, wanting glass-like shine.' },
                  { id: 'hair', emoji: '🪵', title: 'Hair Fall & Thin Roots', desc: 'Weak hair shafts, shedding from hard water, wanting density.' },
                  { id: 'hygiene', emoji: '💕', title: 'Portable Hygiene & Self-Care', desc: 'Cute, gentle skin and hand cleansing while traveling or studying.' }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => {
                      setConcern(opt.id);
                      setStep(3);
                    }}
                    className={`p-4 rounded-2xl border text-left transition-all hover:border-[#788F76] hover:bg-[#788F76]/5 cursor-pointer flex gap-4 items-start h-full group ${
                      concern === opt.id ? 'border-[#788F76] bg-[#788F76]/10' : 'border-neutral-200 bg-white'
                    }`}
                  >
                    <span className="text-2xl shrink-0 p-2 bg-[#FAF8F5] rounded-xl border border-neutral-100">{opt.emoji}</span>
                    <div>
                      <span className="font-bold text-sm text-neutral-800 group-hover:text-[#788F76] transition-colors block">{opt.title}</span>
                      <span className="text-xs text-neutral-500 mt-1 block leading-normal">{opt.desc}</span>
                    </div>
                  </button>
                ))}
              </div>

              <button
                onClick={() => setStep(1)}
                className="text-xs text-[#788F76] hover:underline font-semibold cursor-pointer"
              >
                ← Back to skin type
              </button>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-6 text-left animate-fadeIn">
              <div className="space-y-1">
                <span className="text-xs font-mono uppercase tracking-wider text-[#788F76] font-bold">Step 3 of 3</span>
                <h3 className="font-sans text-lg font-bold text-neutral-800">What is your routine style?</h3>
                <p className="text-xs text-neutral-400">Select how much time you prefer dedicating to your daily skincare healing rituals.</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {[
                  { id: 'simple', title: 'Simple & Fast (1 Step)', desc: 'Just the core essentials. I want to spend less than 2 minutes on my skincare.' },
                  { id: 'ritual', title: 'Complete Ritual (2+ Steps)', desc: 'Multi-step self-care healing. I enjoy facial massages and double layers.' }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => {
                      setRoutineComplexity(opt.id);
                      setStep(4);
                    }}
                    className={`p-4 rounded-2xl border text-left transition-all hover:border-[#788F76] hover:bg-[#788F76]/5 cursor-pointer flex flex-col justify-between h-full group ${
                      routineComplexity === opt.id ? 'border-[#788F76] bg-[#788F76]/10' : 'border-neutral-200 bg-white'
                    }`}
                  >
                    <span className="font-bold text-sm text-neutral-800 group-hover:text-[#788F76] transition-colors">{opt.title}</span>
                    <span className="text-xs text-neutral-500 mt-1">{opt.desc}</span>
                  </button>
                ))}
              </div>

              <button
                onClick={() => setStep(2)}
                className="text-xs text-[#788F76] hover:underline font-semibold cursor-pointer"
              >
                ← Back to concern
              </button>
            </div>
          )}

          {step === 4 && (
            <div className="space-y-6 text-left animate-fadeIn">
              <div className="bg-[#788F76]/5 border border-[#788F76]/20 rounded-2xl p-5 space-y-3">
                <div className="flex justify-between items-center">
                  <span className="text-[10px] font-mono uppercase tracking-[0.2em] text-[#788F76] font-bold">Your Ideal Routine matches:</span>
                  <button
                    onClick={handleResetQuiz}
                    className="text-[10px] font-mono text-[#788F76] hover:underline flex items-center gap-1 cursor-pointer font-bold"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Retake Quiz
                  </button>
                </div>
                <h3 className="font-sans text-xl font-bold text-neutral-800">{recommendation.title}</h3>
                <p className="text-xs text-neutral-600 leading-relaxed">{recommendation.description}</p>
              </div>

              <div className="space-y-4">
                <h4 className="text-xs font-mono uppercase tracking-wider text-neutral-400 font-bold">Recommended Botanical Products:</h4>
                {recommendation.products.length === 0 ? (
                  <div className="bg-white border border-neutral-100 rounded-2xl p-6 text-center text-xs text-neutral-500">
                    No products available
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {recommendation.products.map((prod) => (
                      <div key={prod.id} className="bg-white border border-neutral-100 rounded-2xl p-4 flex gap-3 items-center shadow-xs">
                        <img src={prod.image} alt={prod.name} className="w-16 h-16 object-cover rounded-xl shrink-0 bg-neutral-50 border border-neutral-100" />
                        <div className="min-w-0 flex-1">
                          <h5 className="font-bold text-xs text-neutral-800 truncate">{prod.name}</h5>
                          <p className="text-[10px] text-neutral-400 font-mono mt-0.5 truncate">{prod.skinType}</p>
                          <p className="text-xs font-bold text-[#788F76] mt-1">₨ {prod.price.toLocaleString()}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {recommendation.products.length > 0 && (
                <div className="border-t border-neutral-100 pt-6 space-y-3">
                  <button
                    onClick={handleAddRoutineToCart}
                    className="w-full bg-[#788F76] text-[#FAF8F5] hover:bg-[#5E725C] font-semibold py-3 px-6 rounded-xl flex items-center justify-center gap-2 transition-all duration-300 shadow-md hover:scale-[1.01] cursor-pointer"
                  >
                    <ShoppingBag className="w-4.5 h-4.5" />
                    <span>Add Recommended Routine to Cart</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <p className="text-[10px] text-center text-[#788F76] font-semibold font-mono animate-pulse">
                    🎁 Flat 10% discount promo code "WELCOME10" will be auto-applied at checkout!
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="bg-[#FAF8F5] border-t border-neutral-100 py-4 px-6 flex items-center justify-between text-[10px] text-neutral-400 font-mono">
          <span className="flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5 text-[#D1A066]" />
            Dermatologist Approved
          </span>
          <span>•</span>
          <span>100% Raw Ingredients</span>
          <span>•</span>
          <span>Free Consultation via Helpline</span>
        </div>
      </div>
    </div>
  );
}
